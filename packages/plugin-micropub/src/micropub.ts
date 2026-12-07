import { marked } from 'marked';
import { ContentStoreError, ProtocolError, profileUrl, type AuthProvider, type ContentStoreFactory, type Fetcher, type MediaStore, type Properties, type RequestScope, type SavedPost, type SyndicationTarget, type UpdateOperations } from '@otso/core';
import { channels, channelValue, CITATIONS, createDocument, documentMetadata, documentPreviousUrls, POST_TYPE_PLURALS, POST_TYPE_SPECS, postFolder, postPath, QUILL_TYPES, readDocument, ROOT_TYPES, sanitizePublishingHtml, setDocumentPreviousUrls, SLUG_PATTERN, updateDocument, validateQuill, validPostParams, type QuillType } from '@otso/plugin-preset-markdown';
import { decodeCursor, encodeCursor, listedFiles, listPosts, postTypeFolders, type ReadPost } from './micropub-list';
import { invalidThreadProperty, threadConfig } from '@otso/core';
import { boundedBody, mediaKind, storeMedia } from './media';

export interface MicropubOptions {
	/** The site's profile URL. Posts live under its origin. */
	me: string;
	/** IANA time zone for the local timestamp of a post sent without `published`. */
	timeZone: string;
	auth: AuthProvider;
	store: ContentStoreFactory;
	/** Where uploads go. Without it, photo, video and audio posts are not offered. */
	media?: MediaStore;
	/** Path of the media endpoint, advertised in `q=config`. */
	mediaEndpoint?: string;
	/** Networks posts can be sent to, read on every request. */
	syndicationTargets?: () => SyndicationTarget[];
	/** Called after a post is saved. False means delivery will be retried later. */
	queue?: (post: SavedPost) => Promise<boolean>;
	/** Rewrites a post file before it is saved. */
	enrich?: (markdown: string) => Promise<string>;
}
interface Dependencies { fetcher?: Fetcher; now?: () => Date; id?: () => string }

const folders = Object.values(POST_TYPE_PLURALS);
const bad = (message: string) => new ProtocolError(400, 'invalid_request', message);

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad('Expected an object');
	return value as Record<string, unknown>;
}

/** Form fields become Micropub properties; `name[]` repeats a value, and structured values need JSON. */
function formInput(entries: [string, string][]): { input: Record<string, unknown>; bodyToken: string | undefined } {
	const get = (name: string) => entries.find(([key]) => key === name)?.[1] ?? null;
	for (const name of ['access_token', 'action', 'url', 'h']) if (entries.filter(([key]) => key === name).length > 1) throw bad(`Send ${name} once`);
	const properties: Properties = Object.create(null);
	for (const [name, value] of entries) {
		if (['h', 'access_token', 'action', 'url'].includes(name)) continue;
		const key = name.replace(/\[\]$/, '');
		if (key.includes('[') || key.includes(']')) throw bad('Structured form properties require JSON');
		(properties[key] ??= []).push(value);
	}
	return { input: get('action') !== null ? { action: get('action'), url: get('url'), properties } : { type: [`h-${get('h') ?? 'entry'}`], properties }, bodyToken: get('access_token') ?? undefined };
}

/** Files sent in a multipart create, stored after the request is authorized. */
interface Upload { key: 'photo' | 'video' | 'audio'; file: File }

async function body(request: Request, uploads: boolean): Promise<{ input: Record<string, unknown>; bodyToken: string | undefined; uploads?: Upload[] }> {
	const contentType = request.headers.get('Content-Type') ?? '';
	if (/^multipart\/form-data\s*;/i.test(contentType)) {
		if (!uploads) throw new ProtocolError(415, 'invalid_request', 'Uploads are not enabled; use JSON or form encoding');
		let form: FormData;
		try { form = await new Response(await boundedBody(request), { headers: { 'Content-Type': contentType } }).formData(); }
		catch (cause) { if (cause instanceof ProtocolError) throw cause; throw bad('Malformed multipart request'); }
		const files: Upload[] = [];
		const fields: [string, string][] = [];
		for (const [name, value] of form) {
			if (typeof value === 'string') { fields.push([name, value]); continue; }
			const key = name.replace(/\[\]$/, '');
			if (key !== 'photo' && key !== 'video' && key !== 'audio') throw bad(`Files can only be sent as photo, video or audio, not ${name}`);
			if (mediaKind(value) !== key) throw new ProtocolError(415, 'invalid_request', `Unsupported ${key} file type`);
			files.push({ key, file: value });
		}
		if (files.length > 10) throw bad('Send at most 10 files');
		const parsed = formInput(fields);
		if (files.length && parsed.input.action !== undefined) throw bad('Files can only be sent when creating a post');
		return { ...parsed, uploads: files };
	}
	const reader = request.body?.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (reader) while (true) {
		const { value, done } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > 128 * 1024) { await reader.cancel(); throw new ProtocolError(413, 'invalid_request', 'Request exceeds 128 KiB'); }
		chunks.push(value);
	}
	const bytes = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
	const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const mime = request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
	if (mime === 'application/json') return { input: record(JSON.parse(text)), bodyToken: undefined };
	if (mime && mime !== 'application/x-www-form-urlencoded') throw new ProtocolError(415, 'invalid_request', 'Use JSON, form encoding or multipart');
	const form = new URLSearchParams(text);
	return formInput([...form]);
}

export function timestamp(now: Date, timeZone: string): string {
	const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset' }).formatToParts(now);
	const get = (type: string) => parts.find(p => p.type === type)!.value;
	const zone = get('timeZoneName').replace('GMT', '') || '+00:00';
	return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${zone}`;
}

function dated(value: unknown): string {
	if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)) ||
		!validPostParams({ year: value.slice(0, 4), month: value.slice(5, 7), day: value.slice(8, 10), slug: 'date' })) throw bad('Use a valid published timestamp with a timezone');
	return value;
}

function location(value: unknown, me: string) {
	if (typeof value !== 'string') throw bad('A post URL is required');
	const url = new URL(value);
	if (url.origin !== new URL(me).origin || url.username || url.password || url.search || url.hash) throw bad('Use an owned post URL');
	const match = url.pathname.match(/^\/(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)\/?$/);
	if (!match) throw bad('Use a dated post URL');
	const slug = decodeURIComponent(match[4]);
	const params = { year: match[1], month: match[2], day: match[3], slug };
	if (/[%?#]/.test(slug) || !validPostParams(params)) throw bad('Invalid post URL');
	return { ...params, date: `${match[1]}-${match[2]}-${match[3]}`, url: `${new URL(me).origin}/${match[1]}/${match[2]}/${match[3]}/${encodeURIComponent(slug)}/` };
}

function publicProperties(properties: Properties, removing = false) {
	for (const [key, values] of Object.entries(properties)) {
		if (!Array.isArray(values)) throw bad('Property values must be arrays');
		if (key === 'weight') throw bad('Weight posts are not supported');
		if (key.startsWith('_') || key === 'draft' || key === 'syndicationTargets' || key === 'deleted' || key === 'url' || key.startsWith('mp-')) throw bad(`Unsupported property: ${key}`);
		if (removing && values.length === 0) continue;
		if (key === 'visibility' && (values.length !== 1 || values[0] !== 'public')) throw bad('Private visibility is not enabled');
		if (key === 'post-status' && (values.length !== 1 || !['published', 'draft'].includes(String(values[0])))) throw bad('Use published or draft post-status');
		if (key === 'content') {
			if (values.length !== 1) throw bad('Use one content value');
			const value = values[0];
			if (typeof value !== 'string') {
				if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 1 || typeof value.html !== 'string') throw bad('Use text or one HTML content object');
				values[0] = { html: sanitizePublishingHtml(value.html) };
			}
		}
		if (key === 'published' && (values.length !== 1 || typeof values[0] !== 'string')) throw bad('Use one published timestamp');
		const thread = invalidThreadProperty(key, values);
		if (thread) throw bad(thread);
		if (['category', 'summary'].includes(key) && values.some(value => typeof value !== 'string')) throw bad(`Use text values for ${key}`);
		if (['like-of', 'repost-of', 'bookmark-of', 'in-reply-to', 'photo', 'video', 'audio', 'syndication'].includes(key)) {
			for (const value of values) {
				const href = typeof value === 'string' ? value : value && typeof value === 'object' && !Array.isArray(value) ? value.value ?? value.url : undefined;
				if (typeof href !== 'string' || !['http:', 'https:'].includes(new URL(href).protocol)) throw bad(`Invalid ${key} URL`);
			}
		}
	}
}

/** A Micropub resource server. Issuing tokens is the auth provider's job. */
export function createMicropubHandler(config?: MicropubOptions, dependencies: Dependencies = {}) {
	return async (request: Request): Promise<Response> => {
		const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, If-Match', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Expose-Headers': 'Location, ETag, Warning', 'Cache-Control': 'no-store' };
		const json = (value: unknown, status = 200, extra: HeadersInit = {}) => Response.json(value, { status, headers: { ...headers, ...Object.fromEntries(new Headers(extra)) } });
		try {
			if (!config) throw new ProtocolError(503, 'temporarily_unavailable', 'Publishing is not configured');
			const me = profileUrl(config.me);
			if (new URL(me).pathname !== '/' || new URL(me).search) throw new ProtocolError(503, 'temporarily_unavailable', 'Publishing requires a root profile URL');
			if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
			if (!['GET', 'POST'].includes(request.method)) return json({ error: 'invalid_request' }, 405, { Allow: 'GET, POST, OPTIONS' });
			const url = new URL(request.url);
			const parsed = request.method === 'POST' ? await body(request, !!config.media) : { input: {} as Record<string, unknown>, bodyToken: undefined };
			const input = parsed.input;
			const action = request.method === 'GET' ? (url.searchParams.get('q') === 'source' ? 'update' : '') : (input.action ?? 'create');
			if (typeof action !== 'string' || !['', 'create', 'update', 'delete', 'undelete'].includes(action)) throw bad('Unsupported action');
			const deadline = AbortSignal.timeout(15000);
			const scope: RequestScope = { signal: AbortSignal.any([deadline, request.signal]), ...(dependencies.fetcher ? { fetcher: dependencies.fetcher } : {}) };
			const allow = (needed: string) => config.auth.authorize(request, needed, { ...scope, bodyToken: parsed.bodyToken });
			const targets = () => (config.syndicationTargets?.() ?? []).map(target => ({ id: target.id, uid: new URL(`/syndication/${target.id}`, me).href, name: target.name }));
			/** The ids of the networks named by `mp-syndicate-to`. */
			const requestedSyndication = (value: unknown): string[] => {
				if (value === undefined) return [];
				if (!Array.isArray(value) || value.some(uid => typeof uid !== 'string')) throw new Error('Use an array of syndication target URLs');
				const advertised = targets();
				return [...new Set(value.map(uid => { const target = advertised.find(item => item.uid === uid); if (!target) throw new Error('Syndication target is not configured'); return target.id; }))];
			};
			const advertisedTargets = () => targets().map(({ uid, name }) => ({ uid, name }));
			const enrich = async (markdown: string) => config.enrich ? config.enrich(markdown) : markdown;
			const createDraft = action === 'create' && input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties) && (input.properties as Record<string, unknown>)['post-status'] instanceof Array && ((input.properties as Record<string, unknown>)['post-status'] as unknown[])[0] === 'draft';
			await allow(action === 'undelete' ? 'delete' : createDraft ? 'draft' : action);
			// Files are stored only once the token is known to allow the create.
			if (parsed.uploads?.length) {
				const properties = input.properties as Properties;
				for (const upload of parsed.uploads) (properties[upload.key] ??= []).push(await storeMedia(config.media!, upload.file, { now: dependencies.now }, request.url));
			}
			const store = config.store(scope);
			const now = dependencies.now?.() ?? new Date();
			// Captured before content reads: a competing create in any folder invalidates this write.
			const expectedHead = request.method === 'POST' ? await store.head() : undefined;

			async function find(value: unknown) {
				const target = location(value, me);
				const ms = Date.parse(`${target.date}T00:00:00Z`);
				const dates = [target.date, new Date(ms + 86400000).toISOString().slice(0, 10), new Date(ms - 86400000).toISOString().slice(0, 10)];
				let found: { path: string; content: string; sha: string } | undefined;
				const candidates = folders.flatMap(folder => dates.map(date => `${folder}/${date}-${target.slug}.md`));
				// One tree request narrows dozens of probes to the files that exist; read those together.
				const existing = await store.paths();
				const files = existing
					? await Promise.all(candidates.filter(path => existing.has(path)).map(path => store.read(path)))
					: await candidates.reduce<Promise<Awaited<ReturnType<typeof store.read>>[]>>(async (all, path) => [...await all, await store.read(path)], Promise.resolve([]));
				for (const file of files) {
					if (file && readDocument(file.content).properties.published?.[0]?.toString().startsWith(target.date)) {
						if (found) throw new ProtocolError(409, 'invalid_request', 'Multiple content files share this URL');
						found = file;
					}
				}
				return { target, file: found };
			}


			/** `q=source` without a URL: the post-list extension, newest first, with cursor paging. */
			async function list<T>(source: (doc: ReturnType<typeof readDocument>, postUrl: string) => T) {
				const number = (name: string, fallback: number, max: number) => {
					const value = url.searchParams.get(name);
					if (value === null) return fallback;
					if (!/^\d+$/.test(value)) throw bad(`Use a whole number for ${name}`);
					return Math.min(Number(value), max);
				};
				const limit = Math.max(1, number('limit', 20, 100));
				const offset = number('offset', 0, 100000);
				let selected: Set<string> | undefined;
				let after, before;
				try {
					selected = postTypeFolders(url.searchParams.getAll('post-type'));
					after = url.searchParams.get('after') ? decodeCursor(url.searchParams.get('after')!) : undefined;
					before = url.searchParams.get('before') ? decodeCursor(url.searchParams.get('before')!) : undefined;
				} catch (error) { throw bad((error as Error).message); }
				if ([after, before, offset || undefined].filter(Boolean).length > 1) throw bad('Use one of after, before or offset');
				const paths = await store.paths();
				if (!paths) throw new ProtocolError(503, 'temporarily_unavailable', 'Post list is unavailable');
				const files = listedFiles(paths, selected ?? new Set(folders));
				const origin = new URL(me).origin;
				const result = await listPosts(files, { limit, offset, after, before }, async batch => {
					const posts: ReadPost<T>[] = [];
					for (const file of await store.readMany(batch)) {
						let doc;
						try { doc = readDocument(file.content); } catch { continue; }
						if (doc.properties.deleted?.[0] === true) continue;
						const date = file.path.match(/(\d{4}-\d{2}-\d{2})-[^/]*\.md$/)![1];
						const slug = file.path.slice(file.path.lastIndexOf('/') + 1 + 11, -3);
						const published = String(doc.properties.published?.[0] ?? '');
						const day = /^\d{4}-\d{2}-\d{2}/.test(published) ? published.slice(0, 10) : date;
						const postUrl = `${origin}/${day.replaceAll('-', '/')}/${encodeURIComponent(slug)}/`;
						posts.push({ path: file.path, date, published: Date.parse(published) || 0, value: source(doc, postUrl) });
					}
					return posts;
				});
				const items = result.items;
				const paging = items.length ? { before: encodeCursor(items[0]), ...(result.more ? { after: encodeCursor(items[items.length - 1]) } : {}) } : undefined;
				return { items: items.map(item => item.value), ...(paging ? { paging } : {}) };
			}

			if (request.method === 'GET') {
				const q = url.searchParams.get('q');
				if (q === 'channels') return json({ channels });
				if (q === 'config') return json({ ...(config.media ? { 'media-endpoint': new URL(config.mediaEndpoint ?? '/micropub/media', request.url).href } : {}), 'syndicate-to': advertisedTargets(), ...(advertisedTargets().length ? { 'syndication-thread': threadConfig(config.syndicationTargets?.() ?? [], id => targets().find(target => target.id === id)?.uid ?? id) } : {}), channels, 'post-statuses': ['published', 'draft'], 'post-types': QUILL_TYPES.filter(type => config.media || !['photo', 'video', 'audio'].includes(type)).map(type => ({ type, name: POST_TYPE_SPECS[type].name, h: POST_TYPE_SPECS[type].h, properties: POST_TYPE_SPECS[type].properties, 'required-properties': POST_TYPE_SPECS[type].required })) });
				if (q === 'syndicate-to') return json({ 'syndicate-to': advertisedTargets() });
				if (q !== 'source') throw bad('Unsupported query');
				const filter = url.searchParams.getAll('properties[]');
				const markdown = url.searchParams.get('p3k-content-type') === 'text/markdown';
				const source = (doc: ReturnType<typeof readDocument>, postUrl?: string) => {
					const properties: Properties = { ...doc.properties };
					delete properties.syndicationTargets;
					if (doc.channel) properties['mp-channel'] = [doc.channel];
					// Legacy Markdown bodies are rendered for clients unless the editor asks for the source.
					if (!properties.content && doc.body) {
						if (markdown) Object.assign(properties, { content: [doc.body], 'p3k-content-type': ['text/markdown'] });
						else properties.content = [{ html: sanitizePublishingHtml(marked.parse(doc.body, { async: false })) }];
					}
					if (postUrl) properties.url = [postUrl];
					const selected = filter.length ? Object.fromEntries(Object.entries(properties).filter(([key]) => filter.includes(key) || (postUrl && key === 'url'))) : properties;
					return { ...(!filter.length ? { type: [doc.type] } : {}), properties: selected };
				};
				if (!url.searchParams.has('url')) return json(await list(source));
				const { file } = await find(url.searchParams.get('url'));
				if (!file) throw new ProtocolError(404, 'invalid_request', 'Post not found');
				return json(source(readDocument(file.content)), 200, { ETag: `"${file.sha}"`, 'X-Content-Path': file.path });
			}

			if (action === 'create') {
				if (input.type !== undefined && (!Array.isArray(input.type) || input.type.length !== 1 || !ROOT_TYPES.includes(String(input.type[0])))) throw bad(`Use ${ROOT_TYPES.join(', ')}`);
				const root = (input.type as string[] | undefined)?.[0] ?? 'h-entry';
				const properties = structuredClone(record(input.properties)) as Properties;
				for (const command of ['mp-slug', 'mp-channel']) {
					if (input[command] !== undefined) { if (properties[command] !== undefined) throw bad(`Send ${command} once`); properties[command] = input[command] as Properties[string]; }
				}
				const channel = channelValue(properties['mp-channel']);
				delete properties['mp-channel'];
				const requestedSlug = properties['mp-slug'];
				delete properties['mp-slug'];
				const photoAlts = properties['mp-photo-alt'];
				delete properties['mp-photo-alt'];
				if (photoAlts !== undefined) {
					if (!Array.isArray(photoAlts) || !Array.isArray(properties.photo) || photoAlts.length !== properties.photo.length || photoAlts.some(alt => typeof alt !== 'string') || properties.photo.some(photo => typeof photo !== 'string')) throw bad('Use one text alt value per photo');
					properties.photo = properties.photo.map((photo, index) => ({ value: photo, alt: photoAlts[index] }));
				}
				if (input['mp-syndicate-to'] !== undefined && properties['mp-syndicate-to'] !== undefined) throw bad('Send syndication targets once');
				let requested: string[];
				try { requested = requestedSyndication(input['mp-syndicate-to'] ?? properties['mp-syndicate-to']); } catch { throw bad('Syndication target is not configured'); }
				delete properties['mp-syndicate-to'];
				publicProperties(properties);
				validateQuill(properties, root);
				if (requested.length) properties.syndicationTargets = requested;
				const published = dated(properties.published?.[0] ?? timestamp(now, config.timeZone));
				properties.published = [published];
				const id = dependencies.id?.() ?? crypto.randomUUID().slice(0, 8);
				const title = typeof properties.name?.[0] === 'string' ? properties.name[0].normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) : '';
				if (requestedSlug !== undefined && (!Array.isArray(requestedSlug) || requestedSlug.length !== 1 || typeof requestedSlug[0] !== 'string')) throw bad('Use one slug');
				const slug = requestedSlug?.[0] ?? `${title ? `${title}-` : ''}${id}`;
				if (typeof slug !== 'string' || slug.length > 120) throw bad('Invalid slug');
				const target = location(`${new URL(me).origin}/${published.slice(0, 10).replaceAll('-', '/')}/${encodeURIComponent(slug)}/`, me);
				if ((await find(target.url)).file) throw new ProtocolError(409, 'invalid_request', 'Post URL already exists');
				const folder = postFolder(properties, root);
				if (!['content','name','bookmark-of','in-reply-to','like-of','repost-of','photo','video','audio','item','itinerary','ate','drank','checkin','exercise',...CITATIONS].some(key => properties[key]?.length)) throw bad('Post is empty');
				const path = `${folder}/${target.date}-${slug}.md`;
				const markdown = await enrich(documentMetadata(createDocument(properties), root, channel));
				const saved = await store.write(path, markdown, { expectedHead, message: `Publish ${target.slug}` });
				const queued = config.queue ? await config.queue({ path, markdown, commit: saved.commit }) : true;
				return new Response(null, { status: 202, headers: { ...headers, Location: target.url, ...(!queued ? { Warning: '199 - "Post saved; delivery will retry after publication"' } : {}) } });
			}

			const { file, target } = await find(input.url);
			if (!file) throw new ProtocolError(404, 'invalid_request', 'Post not found');
			const expectedRevision = request.headers.get('If-Match');
			if (expectedRevision && expectedRevision !== `"${file.sha}"`) throw new ProtocolError(412, 'invalid_request', 'Post changed; fetch source before editing');
			const doc = readDocument(file.content);
			const deleted = doc.properties.deleted?.[0] === true;
			let next: string;
			/** A new slug moves the post to a new address; the old one is kept so it redirects. */
			let slug: string | undefined;
			/** A new post type files the post under that type. Its address stays as it is. */
			let retype: QuillType | undefined;
			if (action === 'delete') next = updateDocument(file.content, { replace: { deleted: [true] } });
			else if (action === 'undelete') next = updateDocument(file.content, { delete: ['deleted'] });
			else {
				if (deleted) throw new ProtocolError(410, 'invalid_request', 'Restore the post before editing');
				const operations: UpdateOperations = {};
				for (const key of ['replace', 'add', 'delete'] as const) {
					if (input[key] === undefined) continue;
					if (key === 'delete' && Array.isArray(input[key])) {
						publicProperties(Object.fromEntries(input[key].map(name => { if (typeof name !== 'string') throw bad('Invalid deletion'); return [name, []]; })), true);
						operations.delete = input[key] as string[];
					} else {
						const values = structuredClone(record(input[key])) as Properties;
						publicProperties(values, key === 'delete');
						if (key !== 'delete') validateQuill(values);
						Object.assign(operations, { [key]: values });
					}
				}
				const formProperties = input.properties && typeof input.properties === 'object' && !Array.isArray(input.properties) ? input.properties as Record<string, unknown> : {};
				const requestedValue = input['mp-syndicate-to'] ?? formProperties['mp-syndicate-to'];
				if (requestedValue !== undefined) {
					let requested: string[];
					try { requested = requestedSyndication(requestedValue); } catch { throw bad('Syndication target is not configured'); }
					operations.replace = { ...operations.replace, syndicationTargets: [...new Set([...(doc.properties.syndicationTargets ?? []), ...requested])] };
				}
				const selectedChannel = channelValue(input['mp-channel'] ?? formProperties['mp-channel']);
				const slugValue = input['mp-slug'] ?? formProperties['mp-slug'];
				if (slugValue !== undefined) {
					const value = Array.isArray(slugValue) ? (slugValue.length === 1 ? slugValue[0] : undefined) : slugValue;
					if (typeof value !== 'string' || !SLUG_PATTERN.test(value)) throw bad('Use letters, numbers and hyphens in the slug');
					if (value !== target.slug) slug = value;
				}
				const typeValue = input['mp-post-type'] ?? formProperties['mp-post-type'];
				if (typeValue !== undefined) {
					const value = Array.isArray(typeValue) ? (typeValue.length === 1 ? typeValue[0] : undefined) : typeValue;
					if (typeof value !== 'string' || !(QUILL_TYPES as readonly string[]).includes(value)) throw bad('Unknown post type');
					if (POST_TYPE_PLURALS[value] !== file.path.split('/')[0]) retype = value as QuillType;
				}
				if (!Object.keys(operations).length && selectedChannel === undefined && slug === undefined && typeValue === undefined) throw bad('No update operations');
				const status = operations.replace?.['post-status']?.[0];
				if (status === 'draft') await allow('draft');
				if (status === 'published' && (doc.properties['post-status']?.[0] === 'draft' || doc.properties.draft?.[0] === true)) await allow('create');
				next = updateDocument(file.content, operations);
				// The type asked for decides the root and the folder, as long as the post has what that type needs.
				const root = retype ? `h-${POST_TYPE_SPECS[retype].h}` : doc.type;
				if (selectedChannel !== undefined || retype) next = documentMetadata(next, root, selectedChannel);
				const result = readDocument(next), merged = result.properties;
				validateQuill(merged, root);
				// Older posts keep their text as the file's body, not as a content property.
				if (retype) for (const key of POST_TYPE_SPECS[retype].required) if (!merged[key]?.length && !(key === 'content' && result.body.trim())) throw bad(`Missing ${key} for ${retype}`);
				// Explicit publication also clears legacy draft metadata.
				if (status === 'published') next = updateDocument(next, { delete: ['draft'] });
			}
			if (action === 'update') {
				const nextDoc = readDocument(next);
				const beforeDraft = doc.properties['post-status']?.[0] === 'draft' || doc.properties.draft?.[0] === true;
				const afterDraft = nextDoc.properties['post-status']?.[0] === 'draft' || nextDoc.properties.draft?.[0] === true;
				if (afterDraft && !beforeDraft) await allow('draft');
				if (beforeDraft && !afterDraft) await allow('create');
			}
			let path = file.path;
			let moved: string | undefined;
			if (slug !== undefined) {
				const destination = location(`${new URL(me).origin}/${target.year}/${target.month}/${target.day}/${encodeURIComponent(slug)}/`, me);
				const [, folder, fileDate] = file.path.match(/^([^/]+)\/(\d{4}-\d{2}-\d{2})-/)!;
				path = `${folder}/${fileDate}-${slug}.md`;
				if ((await find(destination.url)).file || await store.read(path)) throw new ProtocolError(409, 'invalid_request', 'Another post already uses that address');
				next = setDocumentPreviousUrls(next, [...documentPreviousUrls(next), postPath(target.date, target.slug)], postPath(target.date, slug));
				moved = destination.url;
			}
			if (retype) {
				path = `${POST_TYPE_PLURALS[retype]}/${path.slice(path.indexOf('/') + 1)}`;
				if (await store.read(path)) throw new ProtocolError(409, 'invalid_request', 'Another post already uses that address');
			}
			if (next !== file.content || path !== file.path) {
				if (action === 'update') next = await enrich(next);
				next = updateDocument(next, { replace: { updated: [timestamp(now, config.timeZone)] } });
				const saved = await store.write(path, next, { sha: file.sha, expectedHead, message: moved ? `Move ${target.slug} to ${slug}` : retype ? `Change ${target.slug} to ${retype}` : `${action} post`, from: file.path });
				await config.queue?.({ path, markdown: next, previous: file.content, commit: saved.commit, previousPath: file.path });
			}
			// Micropub answers 201 with the new address when an update changes a post's URL.
			if (moved) return new Response(null, { status: 201, headers: { ...headers, Location: moved } });
			return new Response(null, { status: 204, headers });
		} catch (error) {
			if (error instanceof ProtocolError) return json({ error: error.code, error_description: error.message }, error.status, error.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {});
			if (error instanceof ContentStoreError) return json({ error: error.outcome === 'conflict' ? 'invalid_request' : 'temporarily_unavailable', error_description: error.outcome === 'unknown' ? 'Write outcome unknown; check source before retrying' : 'Content service could not complete the request' }, error.outcome === 'conflict' ? 409 : 503);
			return json({ error: 'invalid_request', error_description: 'Invalid content or request' }, 400);
		}
	};
}
