/**
 * Your Otso archive as MCP tools. The tools are plain functions over the Otso API, so any
 * host can serve them: Otso Search serves them at /mcp, `otso mcp` over stdio, and on a site
 * this plugin offers them to `@otso/plugin-mcp` through the `mcp-tools` slot.
 */
import { MCP_TOOLS, definePlugin } from '@otso/core';
import { ARCHIVE_INSTRUCTIONS, archiveTools } from './tools';

export * from './tools';

export interface ArchiveSettings {
	/** The Otso server, such as https://my-mac.example.ts.net:5180 */
	server: string;
	/** A token from `otso pair` or `otso mcp token`. */
	token: string;
	timeZone?: string;
}

export const archive = definePlugin<ArchiveSettings>({
	manifest: {
		id: 'archive', kind: 'endpoint', version: '0.1.0', name: 'Otso archive tools',
		description: 'Offers AI clients tools to search and read your Otso archive: search, a day, on this day, the timeline and your sources.',
		// The server's host comes from settings.
		capabilities: ['net:*', 'secrets:read'],
		settings: {
			server: { type: 'url', title: 'Otso server', description: 'Where Otso Search runs, such as https://my-mac.example.ts.net:5180' },
			token: { type: 'secret', title: 'Token', description: 'Made with `otso mcp token` on the Mac that runs Otso Search. Read scope is enough; add capture to let clients save notes.' },
			timeZone: { type: 'string', title: 'Time zone', optional: true, description: 'An IANA name such as America/New_York, for "today" and the times shown. The host\'s own when empty.' }
		},
		provides: { mcp: ['tools'], api: ['otso-api-v1'] }
	},
	setup(kit) {
		const server = new URL(kit.settings.server);
		if (server.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)) {
			throw new Error('archive server must be https, or http on this machine');
		}
		const base = `${server.origin}/api/v1`;
		const authorization = `Bearer ${kit.settings.token}`;
		const call = (path: string, init: RequestInit = {}) =>
			kit.fetch(`${base}${path}`, { ...init, headers: { ...Object.fromEntries(new Headers(init.headers)), authorization } });
		const tools = archiveTools(call, kit.settings.timeZone ? { timeZone: kit.settings.timeZone } : {});
		// The token is this plugin's own, not the caller's: anyone the MCP plugin lets in can search.
		kit.provide(MCP_TOOLS, () => tools);
	}
});
export default archive;
export { ARCHIVE_INSTRUCTIONS };
