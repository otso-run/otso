/**
 * Signing in to a website with IndieAuth and posting drafts to it with Micropub, ported from the
 * Android app's core (Auth.kt, Discovery.kt, Payload.kt, Micropub.kt) so a draft posts the same
 * from every Otso app. Obsidian's own Markdown is what gets sent: embedded pictures are uploaded
 * to the site's media endpoint first, and wiki links become links to the posts they
 * name, or plain text.
 */
import { markdownLink } from './links';
import type { DraftFields, JSONValue } from './note';

export const CLIENT_ID = 'https://www.otso.run/app/';
export const REDIRECT_URI = 'obsidian://otso-auth';

export interface HttpRequest { url: string; method: string; headers: Record<string, string>; body?: ArrayBuffer | string }
export interface HttpResponse { status: number; text: string; headers: Record<string, string>; url?: string }
export type Http = (request: HttpRequest) => Promise<HttpResponse>;

export class OtsoError extends Error {}

const header = (response: HttpResponse, name: string) =>
	Object.entries(response.headers).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

function check(response: HttpResponse, what: string): void {
	if (response.status === 401 || response.status === 403) throw new OtsoError(`Your site didn’t accept the sign-in (${what}). Sign in again in Otso’s settings.`);
	if (response.status < 200 || response.status >= 300) {
		let detail = '';
		try { const value = JSON.parse(response.text) as { error_description?: string; error?: string }; detail = value.error_description || value.error || ''; } catch { /* not JSON */ }
		throw new OtsoError(`Your site answered ${response.status} (${what})${detail ? `: ${detail}` : '.'}`);
	}
}

/** A website address as IndieAuth wants it: HTTPS unless given, with a path. */
export function siteURL(input: string): string {
	let value = input.trim();
	if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
	const url = new URL(value);
	url.hash = '';
	if (!url.pathname) url.pathname = '/';
	return url.toString();
}

// Discovery

function splitOutside(value: string, separator: string): string[] {
	const parts: string[] = [];
	let current = '', quote = '', angle = false;
	for (const char of value) {
		if (quote) { current += char; if (char === quote) quote = ''; continue; }
		if (char === '"' || char === "'") quote = char;
		else if (char === '<') angle = true;
		else if (char === '>') angle = false;
		if (char === separator && !angle) { parts.push(current); current = ''; } else current += char;
	}
	parts.push(current);
	return parts;
}

/** Rel links from a page's Link header and its HTML, the header first. */
export function discoverLinks(html: string, linkHeader: string | undefined, base: string): Record<string, string> {
	const result: Record<string, string> = {};
	const insert = (href: string, rel: string) => {
		let url: URL;
		try { url = new URL(href.replace(/&amp;|&#38;/g, '&').trim(), base); } catch { return; }
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
		for (const key of rel.toLowerCase().split(/\s+/).filter(Boolean)) result[key] ??= url.toString();
	};
	for (const segment of splitOutside(linkHeader ?? '', ',')) {
		const link = segment.match(/^\s*<([^>]+)>(.*)$/s);
		if (!link) continue;
		for (const parameter of splitOutside(link[2]!, ';')) {
			const rel = parameter.match(/^\s*rel\s*=\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*$/i);
			if (rel) insert(link[1]!, rel[1] ?? rel[2] ?? rel[3] ?? '');
		}
	}
	for (const tag of html.replace(/<!--[\s\S]*?-->/g, '').match(/<link\b[^>]*>/gi) ?? []) {
		const attrs: Record<string, string> = {};
		for (const match of tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[match[1]!.toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
		if (attrs.href && attrs.rel) insert(attrs.href, attrs.rel);
	}
	return result;
}

export interface SignInConfiguration { me: string; authorizationEndpoint: string; tokenEndpoint: string; micropub: string; issuer?: string; scopes: string }

export function requestedScopes(supported?: string[]): string {
	const base = ['create', 'update', 'media'];
	if (!supported) return base.join(' ');
	return [...base, 'draft', 'delete'].filter(scope => supported.includes(scope)).join(' ');
}

export async function discover(site: string, http: Http): Promise<SignInConfiguration> {
	const input = siteURL(site);
	const response = await http({ url: input, method: 'GET', headers: { Accept: 'text/html' } });
	check(response, 'loading your site');
	const me = siteURL(response.url || input);
	const links = discoverLinks(response.text, header(response, 'Link'), me);
	let authorization = links['authorization_endpoint'];
	let token = links['token_endpoint'];
	let issuer: string | undefined;
	let scopes = requestedScopes();
	const metadata = links['indieauth-metadata'];
	if (metadata) {
		if (!metadata.startsWith('https://')) throw new OtsoError('Sign-in metadata must use HTTPS.');
		const res = await http({ url: metadata, method: 'GET', headers: { Accept: 'application/json' } });
		check(res, 'loading sign-in metadata');
		const value = JSON.parse(res.text) as Record<string, unknown>;
		issuer = typeof value.issuer === 'string' ? value.issuer : undefined;
		const issuerURL = issuer ? new URL(issuer) : null;
		const metaURL = new URL(metadata);
		if (!issuerURL || issuerURL.protocol !== 'https:' || issuerURL.host !== metaURL.host || issuerURL.search || issuerURL.hash || !metaURL.pathname.startsWith(issuerURL.pathname)) {
			throw new OtsoError('The discovered authorization server metadata has an invalid issuer.');
		}
		if (Array.isArray(value.scopes_supported)) scopes = requestedScopes(value.scopes_supported.filter((item): item is string => typeof item === 'string'));
		if (typeof value.authorization_endpoint === 'string') authorization = value.authorization_endpoint;
		if (typeof value.token_endpoint === 'string') token = value.token_endpoint;
	}
	const micropub = links['micropub'];
	if (!authorization || !token || !micropub) throw new OtsoError('Your site must advertise IndieAuth sign-in and token endpoints and a Micropub endpoint.');
	if (![authorization, token, micropub].every(url => url.startsWith('https://'))) throw new OtsoError('Sign-in requires HTTPS endpoints.');
	return { me, authorizationEndpoint: authorization, tokenEndpoint: token, micropub, issuer, scopes };
}

// IndieAuth with PKCE

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (length: number) => base64url(crypto.getRandomValues(new Uint8Array(length)));

export interface PendingSignIn { configuration: SignInConfiguration; state: string; verifier: string; url: string }

export async function startSignIn(configuration: SignInConfiguration): Promise<PendingSignIn> {
	const state = random(32);
	const verifier = random(48);
	const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
	const params = new URLSearchParams({
		me: configuration.me, client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, state, response_type: 'code',
		scope: configuration.scopes, code_challenge: challenge, code_challenge_method: 'S256'
	});
	const url = configuration.authorizationEndpoint + (configuration.authorizationEndpoint.includes('?') ? '&' : '?') + params.toString();
	return { configuration, state, verifier, url };
}

export interface Account { me: string; micropub: string; scope: string; token: string }

/** Trades the code from `obsidian://otso-auth?code=…&state=…` for a token. */
export async function finishSignIn(pending: PendingSignIn, params: Record<string, string>, http: Http): Promise<Account> {
	if (params.state !== pending.state) throw new OtsoError('Sign-in state did not match. Please try again.');
	if (pending.configuration.issuer && params.iss !== pending.configuration.issuer) throw new OtsoError('Sign-in returned an unexpected authorization server.');
	if (params.error) throw new OtsoError('Your site declined sign-in.');
	if (!params.code) throw new OtsoError('Sign-in returned no authorization code.');
	const body = new URLSearchParams({
		grant_type: 'authorization_code', code: params.code, client_id: CLIENT_ID, redirect_uri: REDIRECT_URI,
		me: pending.configuration.me, code_verifier: pending.verifier
	}).toString();
	const response = await http({ url: pending.configuration.tokenEndpoint, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body });
	check(response, 'finishing sign-in');
	let values: Record<string, unknown>;
	try { values = JSON.parse(response.text) as Record<string, unknown>; } catch { values = Object.fromEntries(new URLSearchParams(response.text)); }
	const token = typeof values.access_token === 'string' ? values.access_token : '';
	const me = typeof values.me === 'string' ? siteURL(values.me) : '';
	if (!token || String(values.token_type ?? '').toLowerCase() !== 'bearer' || !me) throw new OtsoError('Your site didn’t return a valid token.');
	let micropub = pending.configuration.micropub;
	if (me !== pending.configuration.me) {
		// A server may return a more specific profile URL, as long as it names the same authorization server.
		const confirmed = await discover(me, http);
		if (confirmed.authorizationEndpoint !== pending.configuration.authorizationEndpoint) throw new OtsoError('Your site signed in a different address.');
		micropub = confirmed.micropub;
	}
	return { me, micropub, scope: typeof values.scope === 'string' ? values.scope : '', token };
}

// Micropub

export interface ServerConfig { mediaEndpoint?: string; syndicateTo: { uid: string; name: string }[] }

export async function serverConfig(account: Account, http: Http): Promise<ServerConfig> {
	const url = account.micropub + (account.micropub.includes('?') ? '&' : '?') + 'q=config';
	const response = await http({ url, method: 'GET', headers: { Authorization: `Bearer ${account.token}`, Accept: 'application/json' } });
	check(response, 'reading your site’s Micropub settings');
	let value: Record<string, unknown> = {};
	try { value = JSON.parse(response.text) as Record<string, unknown>; } catch { /* an empty config */ }
	const targets = Array.isArray(value['syndicate-to']) ? value['syndicate-to'] : [];
	return {
		mediaEndpoint: typeof value['media-endpoint'] === 'string' ? value['media-endpoint'] : undefined,
		syndicateTo: targets.flatMap(item => {
			const target = item as Record<string, unknown>;
			const uid = typeof target.uid === 'string' ? target.uid : '';
			return uid ? [{ uid, name: typeof target.name === 'string' ? target.name : uid }] : [];
		})
	};
}

function location(response: HttpResponse, base: string): string {
	const value = header(response, 'Location');
	if (value) { try { return new URL(value, response.url || base).toString(); } catch { /* falls through */ } }
	throw new OtsoError('Your site accepted the post but didn’t say where it is. It may have published: check your site before trying again. Your draft is kept.');
}

/** A multipart body with one file, built by hand since `requestUrl` takes bytes. */
function multipart(field: string, name: string, type: string, data: ArrayBuffer): { body: ArrayBuffer; contentType: string } {
	const boundary = '----otso' + random(12);
	const head = new TextEncoder().encode(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name.replace(/"/g, '')}"\r\nContent-Type: ${type}\r\n\r\n`);
	const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
	const body = new Uint8Array(head.length + data.byteLength + tail.length);
	body.set(head, 0); body.set(new Uint8Array(data), head.length); body.set(tail, head.length + data.byteLength);
	return { body: body.buffer, contentType: `multipart/form-data; boundary=${boundary}` };
}

export async function upload(account: Account, mediaEndpoint: string, file: { name: string; type: string; data: ArrayBuffer }, http: Http): Promise<string> {
	const form = multipart('file', file.name, file.type, file.data);
	const response = await http({ url: mediaEndpoint, method: 'POST', headers: { Authorization: `Bearer ${account.token}`, Accept: 'application/json', 'Content-Type': form.contentType }, body: form.body });
	check(response, `uploading ${file.name}`);
	return location(response, mediaEndpoint);
}

// What a draft posts as

const TARGET_PROPERTY: Record<string, string> = { reply: 'in-reply-to', bookmark: 'bookmark-of', like: 'like-of', repost: 'repost-of' };
const MARKDOWN_KINDS = new Set(['note', 'photo', 'reply', 'article', 'bookmark']);
/** Every kind of post, in the order menus show them: the first MAIN_KINDS up front, the rest under More. */
export const KINDS = ['article', 'note', 'photo', 'reply', 'bookmark', 'like', 'repost', 'event', 'review', 'itinerary', 'code', 'weight', 'exercise'] as const;
export const MAIN_KINDS = 3;

const text = (value: JSONValue | undefined): string => typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
const list = (value: JSONValue | undefined): string[] => (Array.isArray(value) ? value.map(text) : text(value).split(',')).map(item => item.trim()).filter(Boolean);
const record = (value: JSONValue | undefined): Record<string, JSONValue> => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const strings = (...values: string[]) => values;

function isURL(value: string): boolean {
	try { const url = new URL(value); return url.protocol === 'https:' || url.protocol === 'http:'; } catch { return false; }
}
function isDate(value: string): boolean {
	return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(value);
}

/** A picture the post needs, by where it is in the note, with its description. */
export interface Picture { source: string; alt: string; url?: string }

/** The pictures a note embeds from the vault: `![[file.png]]`, `![[file.png|alt]]` and `![alt](path)`. */
export function embeddedPictures(body: string): Picture[] {
	const pictures: Picture[] = [];
	for (const match of body.matchAll(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g)) {
		const alt = match[2] && !/^\d+(x\d+)?$/.test(match[2]) ? match[2] : '';
		pictures.push({ source: match[1]!.trim(), alt });
	}
	for (const match of body.matchAll(/!\[([^\]]*)\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)/g)) {
		if (!isURL(match[2]!)) pictures.push({ source: decodeURI(match[2]!), alt: match[1]! });
	}
	return pictures;
}

/**
 * Obsidian's Markdown as plain Markdown: embedded pictures become uploaded links (or are taken
 * out, for posts that carry them as photos), wiki links become links to the posts `post` finds for
 * them or else their text, and comments go.
 */
export function publishableMarkdown(body: string, pictures: Picture[], inline: boolean, post: (target: string) => string | undefined = () => undefined): string {
	const url = (source: string) => pictures.find(picture => picture.source === source)?.url;
	const escape = (value: string) => value.replace(/]/g, '\\]').replace(/\n/g, ' ');
	let result = body.replace(/%%[\s\S]*?%%/g, '');
	result = result.replace(/!\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_all, source: string, alt?: string) => {
		const link = url(source.trim());
		const description = alt && !/^\d+(x\d+)?$/.test(alt) ? alt : '';
		return inline && link ? `![${escape(description)}](${link})` : '';
	});
	result = result.replace(/!\[([^\]]*)\]\(<?([^)>\s]+)>?((?:\s+"[^"]*")?)\)/g, (all, alt: string, source: string, title: string) => {
		if (isURL(source)) return all;
		const link = url(decodeURI(source));
		return inline && link ? `![${alt}](${link}${title})` : '';
	});
	result = result.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_all, target: string, label?: string) => {
		const name = label || target.split('/').pop()!.trim();
		const address = post(target.trim());
		return address ? markdownLink(name, address) : name;
	});
	return result.replace(/\n{3,}/g, '\n\n').trim();
}

export interface PostOptions { markdown: boolean; slugField?: string; syndicationField?: string; weightUnit?: string }

/** Checks a draft has what its kind needs, with the apps' messages. */
export function validate(draft: DraftFields, photos: number): void {
	const meta = draft.meta, fields = record(meta.fields);
	const field = (key: string) => text(fields[key]).trim();
	const need = (value: string, message: string) => { if (!value.trim()) throw new OtsoError(message); };
	switch (draft.type) {
		case 'note': need(draft.body, 'Write something before publishing.'); break;
		case 'photo': if (!photos && !field('photo-url')) throw new OtsoError('Add a photo first.'); break;
		case 'reply': case 'bookmark': case 'like': case 'repost':
			if (!isURL(text(meta.target))) throw new OtsoError('Add the address this post responds to as the target property.');
			break;
		case 'article': if (!photos && !field('photo-url')) need(draft.body, 'Add content before publishing.'); break;
		case 'code': need(draft.body, 'Add content before publishing.'); break;
		case 'event':
			need(draft.title, 'Give the event a name.');
			need(field('start'), 'Choose an event start.');
			break;
		case 'review': {
			need(field('item-name'), 'Name the item you’re reviewing.');
			const rating = Number(field('rating'));
			if (!(rating >= 1 && rating <= 5)) throw new OtsoError('Choose a rating from 1 to 5.');
			break;
		}
		case 'weight': if (!(Number(field('weight')) > 0)) throw new OtsoError('Enter a positive weight.'); break;
		case 'exercise':
			need(field('activity'), 'Choose an activity.');
			if (!(Number(field('minutes')) > 0)) throw new OtsoError('Enter a positive duration in minutes.');
			break;
		case 'itinerary':
			if (!Array.isArray(meta.legs) || !meta.legs.length) throw new OtsoError('Add at least one travel leg.');
			break;
	}
	const published = text(meta.published);
	if (published && !isDate(published)) throw new OtsoError('Enter a publication date with a time zone.');
}

const nested = (type: string, properties: Record<string, unknown>) => ({ type: [type], properties });

/** The Micropub JSON for a new post. `content` is the body as it should be sent. */
export function createPayload(draft: DraftFields, content: string, photos: Picture[], options: PostOptions): Record<string, unknown> {
	validate(draft, photos.length);
	const meta = draft.meta, fields = record(meta.fields);
	const field = (key: string) => text(fields[key]).trim();
	const p: Record<string, unknown> = {};
	const put = (key: string, value: string) => { if (value.trim()) p[key] = [value]; };
	put('name', draft.title);
	const html = meta.html === true;
	const markdown = !html && options.markdown && MARKDOWN_KINDS.has(draft.type);
	if (content) p.content = [html ? { html: content } : content];
	if (markdown && content) put('p3k-content-type', 'text/markdown');
	const tags = list(meta.tags);
	if (tags.length) p.category = tags;
	put(options.slugField ?? 'mp-slug', text(meta.slug));
	put('visibility', text(meta.visibility));
	put('p3k-channel', text(meta.channel));
	put('location', text(meta.location));
	put('published', text(meta.published));
	if (text(meta['post-status']) === 'draft') put('post-status', 'draft');
	const syndication = list(meta['syndicate-to']);
	const visibility = text(meta.visibility);
	if ((!visibility || visibility === 'public') && syndication.length) p[options.syndicationField ?? 'mp-syndicate-to'] = syndication;
	const target = text(meta.target);
	switch (draft.type) {
		case 'reply': put('in-reply-to', target); put('rsvp', field('rsvp')); break;
		case 'bookmark': put('bookmark-of', target); put('summary', field('summary')); break;
		case 'like': put('like-of', target); break;
		case 'repost': put('repost-of', target); break;
		case 'event': {
			for (const key of ['start', 'end', 'slides', 'slides-embed', 'video-link', 'video-embed']) put(key, field(key));
			if (field('conference-name')) p.conference = [nested('h-event', { name: [field('conference-name')], url: strings(field('conference-url')).filter(Boolean) })];
			if (field('place-name')) {
				const place: Record<string, unknown> = { name: [field('place-name')] };
				for (const key of ['street-address', 'locality', 'region', 'country-name', 'latitude', 'longitude', 'url']) if (field(`place-${key}`)) place[key] = [field(`place-${key}`)];
				p.location = [nested('h-card', place)];
			}
			break;
		}
		case 'review':
			p.item = [nested('h-product', { name: [field('item-name')], url: strings(field('item-url')).filter(Boolean) })];
			p.rating = [Number(field('rating'))];
			put('summary', field('summary'));
			break;
		case 'itinerary':
			p.itinerary = (Array.isArray(meta.legs) ? meta.legs : []).map(record).map(leg => nested('h-leg', Object.fromEntries(
				['transit-type', 'operator', 'number', 'origin', 'destination', 'departure', 'arrival'].map(key => [key, [text(leg[key])]]))));
			break;
		case 'code': put('p3k-content-type', 'code/' + (field('language') || 'text')); break;
		case 'weight': p.weight = [nested('h-measure', { num: [Number(field('weight'))], unit: [options.weightUnit ?? 'lb'] })]; break;
		case 'exercise': {
			const workout: Record<string, unknown> = {
				activity: [field('activity')],
				duration: [nested('h-measure', { num: [Number(field('minutes')) * 60], unit: ['second'] })]
			};
			if (Number(field('heartrate')) > 0) workout.heartrate = [nested('h-measure', { num: [Number(field('heartrate'))], unit: ['bpm'] })];
			p.workout = [nested('h-workout', workout)];
			break;
		}
	}
	const external = field('photo-url');
	const photoValues: unknown[] = photos.filter(photo => photo.url).map(photo => photo.alt ? { value: photo.url, alt: photo.alt } : photo.url);
	if (external && isURL(external)) photoValues.push(external);
	if (photoValues.length && draft.type !== 'article') p.photo = photoValues;
	const type = draft.type === 'event' ? 'h-event' : draft.type === 'review' ? 'h-review' : 'h-entry';
	return { type: [type], properties: p };
}

/** A Micropub update for a draft that edits a post (`edits` in its front matter): every value is sent, every empty one removed. */
export function updatePayload(draft: DraftFields, content: string, options: PostOptions): Record<string, unknown> {
	const url = text(draft.meta.edits);
	if (!isURL(url)) throw new OtsoError('No post address to update.');
	const replace: Record<string, unknown> = {};
	const remove: string[] = [];
	const values: Record<string, string | string[]> = { name: draft.title, category: list(draft.meta.tags) };
	const targetProperty = TARGET_PROPERTY[draft.type];
	if (!targetProperty || ['reply', 'bookmark'].includes(draft.type)) values.content = content;
	if (targetProperty) values[targetProperty] = text(draft.meta.target);
	for (const key of Object.keys(values).sort()) {
		const value = values[key]!;
		if (Array.isArray(value) ? !value.length : !value.trim()) { remove.push(key); continue; }
		if (key === 'content' && draft.meta.html === true) replace.content = [{ html: value }];
		else replace[key] = Array.isArray(value) ? value : [value];
		if (key === 'content' && options.markdown && draft.meta.html !== true && MARKDOWN_KINDS.has(draft.type)) replace['p3k-content-type'] = ['text/markdown'];
	}
	return { action: 'update', url, ...(Object.keys(replace).length ? { replace } : {}), ...(remove.length ? { delete: remove } : {}) };
}

export async function send(account: Account, payload: Record<string, unknown>, http: Http): Promise<string> {
	const response = await http({
		url: account.micropub, method: 'POST',
		headers: { Authorization: `Bearer ${account.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
		body: JSON.stringify(payload)
	});
	check(response, payload.action === 'update' ? 'updating the post' : 'publishing');
	if (payload.action === 'update' && !header(response, 'Location')) return String(payload.url);
	return location(response, account.micropub);
}

export interface PublishDeps {
	account: Account;
	http: Http;
	/** A picture's file, from an embed's link or an attachment's path in the drafts folder. */
	readFile(source: string, attachment: boolean): Promise<{ name: string; type: string; data: ArrayBuffer } | null>;
	options: PostOptions;
	/** The address of the published post a wiki link names, if it names one. */
	findPost?(target: string): string | undefined;
}

/**
 * Posts a draft: uploads the pictures it embeds or lists as attachments to the site's media
 * endpoint, then creates the post (or updates the one in `edits`). Returns the post's address.
 */
export async function publish(draft: DraftFields, deps: PublishDeps): Promise<string> {
	const embeds = embeddedPictures(draft.body);
	const attachments: (Picture & { attachment: true })[] = (Array.isArray(draft.meta.attachments) ? draft.meta.attachments : [])
		.map(record)
		.filter(item => text(item.file) && !text(item.type).startsWith('audio/'))
		.map(item => ({ source: text(item.file), alt: text(item.alt), url: text(item.url) || undefined, attachment: true as const }));
	const pictures: Picture[] = [...embeds, ...attachments];
	const pending = pictures.filter(picture => !picture.url);
	if (pending.length) {
		const config = await serverConfig(deps.account, deps.http);
		if (!config.mediaEndpoint) throw new OtsoError('Your site has no media endpoint, so pictures can’t be uploaded.');
		const uploaded = new Map<string, string>();
		for (const picture of pending) {
			const key = (attachments.includes(picture as never) ? 'a:' : 'e:') + picture.source;
			const known = uploaded.get(key);
			if (known) { picture.url = known; continue; }
			const file = await deps.readFile(picture.source, key.startsWith('a:'));
			if (!file) throw new OtsoError(`Can’t find the picture “${picture.source}” in the vault.`);
			picture.url = await upload(deps.account, config.mediaEndpoint, file, deps.http);
			uploaded.set(key, picture.url);
		}
	}
	const editing = !!text(draft.meta.edits);
	// A Micropub update replaces properties rather than adding photos, so an edit keeps its
	// pictures in the text, as an article does.
	const article = draft.type === 'article' || editing;
	let content = publishableMarkdown(draft.body, embeds, article, draft.meta.html === true ? undefined : deps.findPost);
	if (article) {
		const images = attachments.filter(picture => picture.url).map(picture => `![${picture.alt.replace(/]/g, '\\]')}](${picture.url})`);
		content = [content, ...images].filter(Boolean).join('\n\n');
	}
	const payload = editing ? updatePayload(draft, content, deps.options) : createPayload(draft, content, article ? [] : pictures, deps.options);
	return send(deps.account, payload, deps.http);
}
