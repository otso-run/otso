import { describe, expect, test } from 'bun:test';
import {
	createPayload, discover, discoverLinks, embeddedPictures, finishSignIn, publish, publishableMarkdown, startSignIn, updatePayload,
	type Account, type Http, type HttpRequest, type HttpResponse
} from '../src/micropub';

const ID = 'ABCDEF12-0000-4000-8000-000000000000';
const draft = (type: string, body: string, meta: Record<string, never> | Record<string, unknown> = {}, title = '') => ({ id: ID, type, title, body, meta: meta as never });
const options = { markdown: true };

describe('discovery and sign-in', () => {
	test('finds endpoints in the Link header before the HTML', () => {
		const links = discoverLinks(
			'<link rel="micropub" href="/html-micropub"><!-- <link rel="token_endpoint" href="/hidden"> --><link href="/token" rel="token_endpoint">',
			'<https://example.com/micropub>; rel="micropub", </auth>; rel="authorization_endpoint"',
			'https://example.com/'
		);
		expect(links).toEqual({ micropub: 'https://example.com/micropub', authorization_endpoint: 'https://example.com/auth', token_endpoint: 'https://example.com/token' });
	});

	test('signs in with PKCE through the obsidian:// redirect and the site’s metadata', async () => {
		const requests: HttpRequest[] = [];
		const http: Http = async (request): Promise<HttpResponse> => {
			requests.push(request);
			if (request.url === 'https://example.com/') return { status: 200, headers: { Link: '<https://example.com/.well-known/oauth-authorization-server>; rel="indieauth-metadata"' }, text: '<link rel="micropub" href="https://example.com/micropub">' };
			if (request.url.endsWith('oauth-authorization-server')) return { status: 200, headers: {}, text: JSON.stringify({ issuer: 'https://example.com/', authorization_endpoint: 'https://example.com/auth', token_endpoint: 'https://example.com/token', scopes_supported: ['create', 'update', 'media', 'draft'] }) };
			if (request.url === 'https://example.com/token') return { status: 200, headers: {}, text: JSON.stringify({ access_token: 't0k', token_type: 'Bearer', me: 'https://example.com/', scope: 'create update media draft' }) };
			return { status: 404, headers: {}, text: '' };
		};
		const configuration = await discover('example.com', http);
		expect(configuration.scopes).toBe('create update media draft');
		const pending = await startSignIn(configuration);
		const url = new URL(pending.url);
		expect(url.searchParams.get('redirect_uri')).toBe('obsidian://otso-auth');
		expect(url.searchParams.get('client_id')).toBe('https://www.otso.run/app/');
		expect(url.searchParams.get('code_challenge_method')).toBe('S256');
		await expect(finishSignIn(pending, { code: 'c', state: 'wrong', iss: 'https://example.com/' }, http)).rejects.toThrow('state');
		const account = await finishSignIn(pending, { code: 'c', state: pending.state, iss: 'https://example.com/' }, http);
		expect(account).toEqual({ me: 'https://example.com/', micropub: 'https://example.com/micropub', scope: 'create update media draft', token: 't0k' });
		const body = new URLSearchParams(String(requests.at(-1)!.body));
		expect(body.get('code_verifier')).toBe(pending.verifier);
	});
});

describe('posts', () => {
	test('a note with tags, a slug and syndication', () => {
		expect(createPayload(draft('note', 'Hello **world**', { tags: ['a', 'b'], slug: 'hi', 'syndicate-to': ['https://social.example.org/'] }), 'Hello **world**', [], options)).toEqual({
			type: ['h-entry'],
			properties: { content: ['Hello **world**'], 'p3k-content-type': ['text/markdown'], category: ['a', 'b'], 'mp-slug': ['hi'], 'mp-syndicate-to': ['https://social.example.org/'] }
		});
	});

	test('a reply needs its target, and a review its rating', () => {
		expect(() => createPayload(draft('reply', 'Yes'), 'Yes', [], options)).toThrow('target');
		expect(createPayload(draft('reply', 'Yes', { target: 'https://example.org/post' }), 'Yes', [], options).properties).toMatchObject({ 'in-reply-to': ['https://example.org/post'] });
		expect(() => createPayload(draft('review', '', { fields: { 'item-name': 'Book', rating: '9' } }), '', [], options)).toThrow('rating');
	});

	test('Obsidian Markdown: embeds become uploaded pictures and wiki links become text', () => {
		const body = 'See [[Other note|this]] and [[Folder/Plain]].\n\n![[cat.jpg|A cat]]\n\n![dog](pics/dog%20one.png)\n\n![web](https://example.org/x.png)%% private %%';
		const pictures = embeddedPictures(body);
		expect(pictures).toEqual([{ source: 'cat.jpg', alt: 'A cat' }, { source: 'pics/dog one.png', alt: 'dog' }]);
		pictures[0]!.url = 'https://example.com/media/cat.jpg';
		pictures[1]!.url = 'https://example.com/media/dog.png';
		expect(publishableMarkdown(body, pictures, true)).toBe('See this and Plain.\n\n![A cat](https://example.com/media/cat.jpg)\n\n![dog](https://example.com/media/dog.png)\n\n![web](https://example.org/x.png)');
		expect(publishableMarkdown(body, pictures, false)).toBe('See this and Plain.\n\n![web](https://example.org/x.png)');
	});

	test('an edit of a published post replaces what it has and removes what is empty', () => {
		expect(updatePayload(draft('note', 'New text', { edits: 'https://example.com/notes/1' }, ''), 'New text', options)).toEqual({
			action: 'update', url: 'https://example.com/notes/1',
			replace: { content: ['New text'], 'p3k-content-type': ['text/markdown'] }, delete: ['category', 'name']
		});
	});

	test('publishing uploads pictures first, then posts them as photos', async () => {
		const account: Account = { me: 'https://example.com/', micropub: 'https://example.com/micropub', scope: 'create media', token: 't' };
		const posted: unknown[] = [];
		const http: Http = async (request): Promise<HttpResponse> => {
			if (request.url.endsWith('q=config')) return { status: 200, headers: {}, text: JSON.stringify({ 'media-endpoint': 'https://example.com/media' }) };
			if (request.url === 'https://example.com/media') return { status: 201, headers: { location: '/media/1.jpg' }, text: '' };
			posted.push(JSON.parse(String(request.body)));
			return { status: 201, headers: { Location: 'https://example.com/notes/2' }, text: '' };
		};
		const read: string[] = [];
		const url = await publish(draft('note', 'Look ![[cat.jpg|A cat]]', { attachments: [{ file: 'media/abcdef12-11111111.png', type: 'image/png' }] }), {
			account, http, options,
			readFile: async (source, attachment) => { read.push(`${attachment}:${source}`); return { name: source, type: 'image/jpeg', data: new ArrayBuffer(3) }; }
		});
		expect(url).toBe('https://example.com/notes/2');
		expect(read).toEqual(['false:cat.jpg', 'true:media/abcdef12-11111111.png']);
		expect(posted[0]).toEqual({ type: ['h-entry'], properties: {
			content: ['Look'], 'p3k-content-type': ['text/markdown'],
			photo: [{ value: 'https://example.com/media/1.jpg', alt: 'A cat' }, 'https://example.com/media/1.jpg']
		} });
	});

	test('an edit with a new picture keeps it in the text, since an update can’t add photos', async () => {
		const account: Account = { me: 'https://example.com/', micropub: 'https://example.com/micropub', scope: 'update media', token: 't' };
		const posted: unknown[] = [];
		const http: Http = async (request): Promise<HttpResponse> => {
			if (request.url.endsWith('q=config')) return { status: 200, headers: {}, text: JSON.stringify({ 'media-endpoint': 'https://example.com/media' }) };
			if (request.url === 'https://example.com/media') return { status: 201, headers: { Location: 'https://example.com/media/p.png' }, text: '' };
			posted.push(JSON.parse(String(request.body)));
			return { status: 200, headers: {}, text: '' };
		};
		const url = await publish(draft('note', 'See ![[photo.png]]', { edits: 'https://example.com/notes/1' }), {
			account, http, options, readFile: async source => ({ name: source, type: 'image/png', data: new ArrayBuffer(1) })
		});
		expect(url).toBe('https://example.com/notes/1');
		expect((posted[0] as { replace: { content: string[] } }).replace.content).toEqual(['See ![](https://example.com/media/p.png)']);
	});
});
