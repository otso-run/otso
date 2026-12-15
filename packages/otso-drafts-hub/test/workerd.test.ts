/**
 * Runs the bundled Worker in workerd, Cloudflare's own runtime, through Miniflare: real Durable
 * Objects with SQLite storage, hibernatable WebSockets, and Automerge's wasm build for workerd.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import * as Automerge from '@automerge/automerge';
import { bearerProtocol, type DraftDoc } from '../src/index';

const ID = '0F0F0F0F-0000-4000-8000-000000000000';
let mf: Miniflare;

beforeAll(async () => {
	const bundle = await build({
		entryPoints: [new URL('./workerd-entry.ts', import.meta.url).pathname], bundle: true, write: false, format: 'esm',
		platform: 'neutral', conditions: ['workerd', 'worker', 'import'], mainFields: ['module', 'main'],
		loader: { '.wasm': 'binary' }, external: ['cloudflare:*'], logLevel: 'silent'
	});
	mf = new Miniflare({
		modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: '2026-08-01', compatibilityFlags: ['nodejs_compat'],
		durableObjects: { DRAFT_ROOMS: { className: 'DraftRoomObject', useSQLite: true }, DRAFT_INDEX: { className: 'DraftIndexObject', useSQLite: true } },
		bindings: { ME: 'https://example.com/', INTROSPECTION_ENDPOINT: 'https://example.com/auth/introspect' },
		outboundService: async (request: Request) => {
			const token = new URLSearchParams(await request.text()).get('token');
			return Response.json(token === 'good' ? { active: true, me: 'https://example.com/', scope: 'create' } : { active: false });
		}
	});
}, 60_000);

afterAll(async () => { await mf?.dispose(); });

const auth = { Authorization: 'Bearer good' };

describe('in workerd', () => {
	test('merges, lists and syncs live over a real WebSocket', async () => {
		const doc = Automerge.change(Automerge.init<DraftDoc>(), draft => { draft.id = ID; draft.title = 'Workerd'; draft.body = 'hello'; });
		const posted = await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${ID}`, { method: 'POST', headers: auth, body: Automerge.save(doc) as Uint8Array<ArrayBuffer> });
		expect(posted.status).toBe(200);
		expect(Automerge.load<DraftDoc>(new Uint8Array(await posted.arrayBuffer())).body).toBe('hello');
		expect(await (await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${ID}`, { headers: auth })).text()).toContain('hello');
		expect((await mf.dispatchFetch('https://hub.example.com/v1/drafts', { headers: { Authorization: 'Bearer bad' } })).status).toBe(401);

		const response = await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${ID}/sync`, { headers: { ...auth, Upgrade: 'websocket' } });
		expect(response.status).toBe(101);
		const socket = response.webSocket!;
		socket.accept();
		let local = Automerge.init<DraftDoc>(), sync = Automerge.initSyncState();
		const received = new Promise<void>(resolve => {
			socket.addEventListener('message', event => {
				[local, sync] = Automerge.receiveSyncMessage(local, sync, new Uint8Array(event.data as ArrayBuffer));
				const [next, reply] = Automerge.generateSyncMessage(local, sync);
				sync = next;
				if (reply) socket.send(reply as Uint8Array<ArrayBuffer>);
				if (local.body === 'hello') resolve();
			});
		});
		const [next, first] = Automerge.generateSyncMessage(local, sync);
		sync = next;
		if (first) socket.send(first as Uint8Array<ArrayBuffer>);
		await received;
		expect(local.title).toBe('Workerd');
		socket.close();

		const list = await (await mf.dispatchFetch('https://hub.example.com/v1/drafts', { headers: auth })).json() as { drafts: { title: string }[] };
		expect(list.drafts[0]?.title).toBe('Workerd');
	}, 30_000);

	test('a browser socket can carry its token as a subprotocol', async () => {
		const open = (token: string) => mf.dispatchFetch(`https://hub.example.com/v1/drafts/${ID}/sync`, {
			headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': `otso-drafts, ${bearerProtocol(token)}` }
		});
		const refused = await open('bad');
		expect(refused.status).toBe(401);
		const response = await open('good');
		expect(response.status).toBe(101);
		expect(response.headers.get('Sec-WebSocket-Protocol')).toBe('otso-drafts');
		const socket = response.webSocket!;
		socket.accept();
		let local = Automerge.init<DraftDoc>(), sync = Automerge.initSyncState();
		const received = new Promise<void>(resolve => {
			socket.addEventListener('message', event => {
				[local, sync] = Automerge.receiveSyncMessage(local, sync, new Uint8Array(event.data as ArrayBuffer));
				const [next, reply] = Automerge.generateSyncMessage(local, sync);
				sync = next;
				if (reply) socket.send(reply as Uint8Array<ArrayBuffer>);
				if (local.title === 'Workerd') resolve();
			});
		});
		const [next, first] = Automerge.generateSyncMessage(local, sync);
		sync = next;
		if (first) socket.send(first as Uint8Array<ArrayBuffer>);
		await received;
		socket.close();
		// Without the otso-drafts subprotocol beside it, the token isn't read from the protocol list.
		const bare = await mf.dispatchFetch(`https://hub.example.com/v1/drafts/${ID}/sync`, { headers: { Upgrade: 'websocket', 'Sec-WebSocket-Protocol': bearerProtocol('good') } });
		expect(bare.status).toBe(401);
	}, 30_000);
});
