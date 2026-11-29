import * as runner from 'bun:test';
import { AUTH, createKit, memoryPlatform } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { introspectionAuth } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, introspectionAuth);

test('asks the configured endpoint, with the server credential, and enforces scope and owner', async () => {
	const seen: { url: string; authorization: string | null; body: string }[] = [];
	let answer: unknown = { active: true, me: 'https://example.com/', scope: 'create' };
	const kit = await createKit({
		me: 'https://example.com/', platform: memoryPlatform(), plugins: [introspectionAuth({ endpoint: 'https://auth.example/introspect', token: 'server-credential' })],
		fetch: (async (url: string, init: RequestInit) => { seen.push({ url, authorization: new Headers(init.headers).get('Authorization'), body: String(init.body) }); return Response.json(answer); }) as typeof fetch
	});
	const auth = kit.use(AUTH)!;
	const request = () => new Request('https://example.com/micropub', { headers: { Authorization: 'Bearer client-token' } });
	expect(await auth.authorize(request(), 'create')).toEqual({ me: 'https://example.com/', clientId: undefined });
	expect(seen).toEqual([{ url: 'https://auth.example/introspect', authorization: 'Bearer server-credential', body: 'token=client-token' }]);
	await expect(auth.authorize(request(), 'delete')).rejects.toMatchObject({ status: 403, code: 'insufficient_scope' });
	answer = { active: true, me: 'https://someone-else.example/', scope: 'create' };
	await expect(auth.authorize(request(), 'create')).rejects.toMatchObject({ status: 401 });
	answer = { active: false };
	await expect(auth.authorize(request(), 'create')).rejects.toMatchObject({ status: 401 });
});

test('refuses a plain http endpoint', async () => {
	await expect(createKit({ me: 'https://example.com/', platform: memoryPlatform(), plugins: [introspectionAuth({ endpoint: 'http://auth.example/introspect' })] })).rejects.toThrow('must be https');
});
