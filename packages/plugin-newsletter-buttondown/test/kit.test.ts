import * as runner from 'bun:test';
import { createKit, memoryPlatform } from '@otso/core';
import { manifestContract } from '@otso/testkit';
import { buttondownNewsletter } from '../src/index';

const { test, expect } = runner;
manifestContract(runner, buttondownNewsletter);

const ORIGIN = 'https://example.com';

async function site(settings: Record<string, unknown> = { apiKey: 'bd-secret-key', clientIpHeader: 'x-visitor' }) {
	const sent: { url: string; init?: RequestInit }[] = [];
	const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => { sent.push({ url: String(input), init }); return new Response('{}', { status: 201 }); }) as typeof globalThis.fetch;
	const kit = await createKit({ me: `${ORIGIN}/`, platform: memoryPlatform(), fetch, plugins: [buttondownNewsletter(settings)] });
	const post = (body: BodyInit, headers: Record<string, string>, path = '/api/subscribe') => kit.fetch(new Request(ORIGIN + path, { method: 'POST', body, headers, redirect: 'manual' })) as Promise<Response>;
	return { kit, sent, post };
}

test('a JSON signup reaches Buttondown with the key and the visitor address, and the key never comes back', async () => {
	const { kit, sent, post } = await site();
	const response = await post(JSON.stringify({ email: ' reader@example.org ' }), { 'content-type': 'application/json', 'x-visitor': '203.0.113.7' });
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({ ok: true, status: 'subscribed' });
	expect(sent).toHaveLength(1);
	expect(sent[0].url).toBe('https://api.buttondown.com/v1/subscribers');
	expect((sent[0].init!.headers as Record<string, string>).Authorization).toBe('Token bd-secret-key');
	expect(JSON.parse(String(sent[0].init!.body))).toEqual({ email_address: 'reader@example.org', type: 'unactivated', ip_address: '203.0.113.7' });
	expect(JSON.stringify(kit.describe())).not.toContain('bd-secret-key');
	// A bad address is refused here, before any request.
	expect((await post(JSON.stringify({ email: 'nope' }), { 'content-type': 'application/json' })).status).toBe(400);
	expect(sent).toHaveLength(1);
	expect((await kit.fetch(new Request(`${ORIGIN}/api/subscribe`)))!.status).toBe(405);
});

test('a plain form goes back to the page it came from, and only to this site', async () => {
	const { sent, post } = await site();
	const form = () => new URLSearchParams({ email: 'reader@example.org' });
	const back = await post(form(), { 'content-type': 'application/x-www-form-urlencoded', referer: `${ORIGIN}/notes/?page=2` });
	expect(back.status).toBe(303);
	expect(back.headers.get('location')).toBe('/notes/?page=2&subscribe=subscribed');
	const elsewhere = await post(form(), { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://elsewhere.example.net/page' });
	expect(elsewhere.headers.get('location')).toBe('/?subscribe=subscribed');
	expect(sent).toHaveLength(2);
	// A path that begins with two slashes would send the reader to another site.
	for (const referer of [`${ORIGIN}//elsewhere.example.net/page`, `${ORIGIN}/\\elsewhere.example.net/page`]) {
		const tricked = await post(form(), { 'content-type': 'application/x-www-form-urlencoded', referer });
		expect(tricked.headers.get('location')).toBe('/?subscribe=subscribed');
	}
});

test('JSON that is not an object is an invalid address, not a crash', async () => {
	const { sent, post } = await site();
	for (const body of ['null', '[]', '7', '"reader@example.org"', '{']) {
		const response = await post(body, { 'content-type': 'application/json' });
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, status: 'invalid' });
	}
	expect(sent).toEqual([]);
});

test('a filled hidden field is told it worked and nothing is sent; no key answers plainly', async () => {
	const { sent, post } = await site();
	const trapped = await post(JSON.stringify({ email: 'bot@example.org', website: 'https://spam.example.net' }), { 'content-type': 'application/json' });
	expect(await trapped.json()).toEqual({ ok: true, status: 'subscribed' });
	expect(sent).toEqual([]);

	const unset = await site({ path: '/newsletter/signup' });
	const response = await unset.post(JSON.stringify({ email: 'reader@example.org' }), { 'content-type': 'application/json' }, '/newsletter/signup');
	expect(response.status).toBe(503);
	expect(await response.json()).toMatchObject({ ok: false, status: 'unavailable' });
	expect(unset.sent).toEqual([]);
	await expect(site({ path: 'subscribe' })).rejects.toThrow('paths on your site');
});
