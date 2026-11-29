/**
 * Micropub as tools for AI clients (https://modelcontextprotocol.io/). It maps a handful of
 * tools onto Micropub requests and nothing else: every call goes through the Micropub
 * handler, which checks the caller's token and its scopes as it would for any client.
 * The MCP plugin serves them.
 */
import type { McpTool } from '@otso/core';

/** Sends one Micropub request (query string such as `?q=config`) and returns the response. */
export type MicropubCall = (query: string, init?: RequestInit) => Promise<Response>;

type ToolDefinition = Omit<McpTool, 'call'>;

const URL_PROPERTIES = ['in-reply-to', 'like-of', 'repost-of', 'bookmark-of'] as const;

export const MICROPUB_TOOLS: ToolDefinition[] = [
	{
		name: 'micropub_config', title: 'Micropub configuration',
		description: 'Read the Micropub configuration: post types, post statuses, syndication targets and channels.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		annotations: { readOnlyHint: true }
	},
	{
		name: 'micropub_list_posts', title: 'List posts',
		description: 'List recent posts and drafts, newest first, with their URLs and properties.',
		inputSchema: {
			type: 'object',
			properties: {
				limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many posts, default 10.' },
				post_type: { type: 'string', description: 'Only this post type, such as note, article, bookmark, like, reply or photo.' },
				after: { type: 'string', description: 'The paging cursor from a previous call, for older posts.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: true }
	},
	{
		name: 'micropub_get_post', title: 'Read a post',
		description: 'Read one post’s source properties (Microformats2 JSON) by its URL.',
		inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The post’s URL on this site.' } }, required: ['url'], additionalProperties: false },
		annotations: { readOnlyHint: true }
	},
	{
		name: 'micropub_create_post', title: 'Create a post',
		description: 'Create a post. It is saved as a draft unless post_status is "published"; publish only when the owner explicitly asks to. Content is Markdown.',
		inputSchema: {
			type: 'object',
			properties: {
				content: { type: 'string', description: 'The post body, in Markdown.' },
				name: { type: 'string', description: 'A title, for articles. Leave out for notes.' },
				summary: { type: 'string' },
				category: { type: 'array', items: { type: 'string' }, description: 'Tags.' },
				post_status: { type: 'string', enum: ['draft', 'published'], description: 'Default draft.' },
				...Object.fromEntries(URL_PROPERTIES.map((key) => [key.replaceAll('-', '_'), { type: 'string', description: `The URL this post is a ${key.replace('-of', '').replace('in-reply-to', 'reply')} of.` }])),
				slug: { type: 'string', description: 'The address slug, such as my-post.' }
			},
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false }
	},
	{
		name: 'micropub_update_post', title: 'Update a post',
		description: 'Change a post: replace properties, add values, or delete properties. Content is Markdown.',
		inputSchema: {
			type: 'object',
			properties: {
				url: { type: 'string' },
				replace: { type: 'object', description: 'Properties to replace, each a list of values, such as {"content": ["…"], "post-status": ["published"]}.', additionalProperties: { type: 'array' } },
				add: { type: 'object', description: 'Values to add, such as {"category": ["indieweb"]}.', additionalProperties: { type: 'array' } },
				delete: { type: 'array', items: { type: 'string' }, description: 'Property names to remove.' }
			},
			required: ['url'],
			additionalProperties: false
		},
		annotations: { readOnlyHint: false, destructiveHint: false }
	}
];

export class ToolInputError extends Error {}

const str = (value: unknown, name: string, max = 20_000): string | undefined => {
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value !== 'string' || value.length > max) throw new ToolInputError(`${name} must be text`);
	return value;
};

async function micropubResult(response: Response): Promise<{ ok: boolean; text: string }> {
	const location = response.headers.get('location');
	const body = await response.text();
	let detail = body;
	try {
		const json = JSON.parse(body) as Record<string, unknown>;
		detail = typeof json.error === 'string' ? `${json.error}: ${json.error_description ?? ''}`.trim() : JSON.stringify(json, null, 1);
	} catch { /* plain text */ }
	if (!response.ok) return { ok: false, text: `Micropub answered ${response.status}. ${detail}`.trim() };
	return { ok: true, text: [location ? `Location: ${location}` : '', detail].filter(Boolean).join('\n') || `Done (${response.status}).` };
}

/** Run one tool. Returns MCP `CallToolResult` content. */
export async function callMicropubTool(call: MicropubCall, name: string, input: Record<string, unknown> = {}): Promise<{ content: { type: 'text'; text: string }[]; isError?: boolean }> {
	const done = ({ ok, text }: { ok: boolean; text: string }) => ({ content: [{ type: 'text' as const, text: text.slice(0, 30_000) }], ...(ok ? {} : { isError: true }) });
	const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	try {
		switch (name) {
			case 'micropub_config': return done(await micropubResult(await call('?q=config')));
			case 'micropub_list_posts': {
				const query = new URLSearchParams({ q: 'source', limit: String(Math.min(Math.max(Number(input.limit) || 10, 1), 50)) });
				const type = str(input.post_type, 'post_type', 40), after = str(input.after, 'after', 400);
				if (type) query.set('post-type', type);
				if (after) query.set('after', after);
				return done(await micropubResult(await call(`?${query}`)));
			}
			case 'micropub_get_post': {
				const url = str(input.url, 'url', 2000);
				if (!url) throw new ToolInputError('url is required');
				return done(await micropubResult(await call(`?${new URLSearchParams({ q: 'source', url })}`)));
			}
			case 'micropub_create_post': {
				const properties: Record<string, unknown[]> = {};
				const content = str(input.content, 'content');
				if (content) properties.content = [content];
				for (const key of ['name', 'summary'] as const) { const value = str(input[key], key, 2000); if (value) properties[key] = [value]; }
				for (const key of URL_PROPERTIES) { const value = str(input[key.replaceAll('-', '_')], key, 2000); if (value) properties[key] = [value]; }
				if (Array.isArray(input.category)) properties.category = input.category.filter((tag): tag is string => typeof tag === 'string' && !!tag.trim()).slice(0, 20);
				properties['post-status'] = [input.post_status === 'published' ? 'published' : 'draft'];
				if (!Object.keys(properties).some((key) => key !== 'post-status' && key !== 'category')) throw new ToolInputError('A post needs content, a name or a URL it responds to');
				const slug = str(input.slug, 'slug', 120);
				return done(await micropubResult(await call('', json({ type: ['h-entry'], properties, ...(slug ? { 'mp-slug': [slug] } : {}) }))));
			}
			case 'micropub_update_post': {
				const url = str(input.url, 'url', 2000);
				if (!url) throw new ToolInputError('url is required');
				const body: Record<string, unknown> = { action: 'update', url };
				const lists = (value: unknown, key: string) => {
					if (value === undefined) return;
					if (!value || typeof value !== 'object' || Array.isArray(value) || Object.values(value).some((item) => !Array.isArray(item))) throw new ToolInputError(`${key} must map property names to lists`);
					body[key] = value;
				};
				lists(input.replace, 'replace');
				lists(input.add, 'add');
				if (input.delete !== undefined) {
					if (!Array.isArray(input.delete) || input.delete.some((item) => typeof item !== 'string')) throw new ToolInputError('delete must list property names');
					body.delete = input.delete;
				}
				if (!body.replace && !body.add && !body.delete) throw new ToolInputError('Say what to change');
				return done(await micropubResult(await call('', json(body))));
			}
		}
		return done({ ok: false, text: `Unknown tool ${name}` });
	} catch (error) {
		if (error instanceof ToolInputError) return done({ ok: false, text: error.message });
		throw error;
	}
}


/** The Micropub tools, ready for an MCP server: each call is one Micropub request made as the caller. */
export function micropubMcpTools(call: MicropubCall): McpTool[] {
	return MICROPUB_TOOLS.map(tool => ({ ...tool, call: (args: Record<string, unknown>) => callMicropubTool(call, tool.name, args) }));
}
