/**
 * Brings the owner's own Mastodon and Bluesky activity back to the site as posts (PESOS):
 * posts written there, and optionally likes and reposts. Anything the site already has,
 * including posts it sent out itself, is recognized and never imported twice.
 */
import { ContentStoreError, DeliveryError, publicUrl, safePublicFetch, type BlobStore, type ContentStore, type MediaStore, type PublicFetcher } from '@otso/core';
import { POST_TYPE_PLURALS, createDocument, getPostPermalink, parsePost, readDocument, updateDocument, type Properties } from '@otso/plugin-preset-markdown';
import { duplicateOriginal } from './duplicates';
import { archiveLinkPreviewProperties, archivePhotoProperties, mediaImageStore } from './media';
import { blueskyPage, blueskyPublic, blueskySyndicationUrls, mastodonPage, type Activity, type GetJson, type Page } from './providers';

export interface ImportConfig {
	/** The site's profile URL, such as https://example.com/. */
	me: string;
	timeZone: string;
	state: BlobStore;
	store: ContentStore;
	/** Where imported photos are copied. Without it, photos keep pointing at the network. */
	media?: MediaStore;
	mastodon?: { instance: string; token: string };
	bluesky?: { identifier: string; service: string };
	likes: boolean;
	reposts: boolean;
	/** The site shows a single line break in Markdown as a line break. */
	markdownLineBreaks?: boolean;
	/** Told what each run did, stage by stage. Never given tokens, URLs or upstream text. */
	log?(entry: Record<string, unknown>): void;
}
interface IndexEntry { path: string; sha: string; properties: Properties; permalink: string }
interface FeedState { pending: string[]; seen: string[] }
interface State { feeds: Record<string, FeedState> }
class UpstreamError extends Error {
	constructor(readonly status: number) { super(`Import upstream status ${status}`); }
}
export interface ImportDependencies { fetcher?: PublicFetcher; now?: () => number; dryRun?: boolean }
export interface ImportResult { imported: number; merged: number; skipped: number; feeds: number; failedFeeds: number; dryRun: boolean; busy?: boolean }
const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2, '0')).join('');
const strings = (values: unknown) => (Array.isArray(values) ? values : typeof values === 'string' ? [values] : []).filter((v): v is string => typeof v === 'string');

/** The action forms part of identity: liking and reposting one URL are different actions. */
export function identity(kind: Activity['kind'], value: string, actors: Record<string,string> = {}): string {
 try {
  if (value.startsWith('at://')) value = value.replace(/^at:\/\/([^/]+)\/app.bsky.feed.post\/(.+)$/, 'https://bsky.app/profile/$1/post/$2');
  let url = new URL(value);
  const alias = actors[url.origin + url.pathname.replace(/\/$/,'')];
  if (alias) url = new URL(alias);
  const blue = url.hostname === 'bsky.app' && url.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)\/?$/);
  if (blue) return `${kind}:bsky:${actors[blue[1].toLowerCase()] ?? blue[1].toLowerCase()}:${blue[2]}`;
  const mastodon = url.pathname.match(/^\/(?:@[^/]+\/|users\/[^/]+\/statuses\/|web\/statuses\/)(\d+)\/?$/);
  if (mastodon) return `${kind}:mastodon:${url.hostname}:${mastodon[1]}`;
  url.hash = ''; url.search = ''; url.pathname = url.pathname.replace(/\/$/,'');
  return `${kind}:${url.href}`;
 } catch { return `${kind}:${value}`; }
}
export function indexIdentities(entries: (Pick<IndexEntry,'properties'> & Partial<Pick<IndexEntry,'permalink'>>)[], actors: Record<string,string> = {}): Set<string> {
 const result = new Set<string>();
 for (const {properties:p,permalink} of entries) {
  if (permalink) result.add(identity('post',permalink,actors));
  const kind = p['like-of']?.length ? 'like' : p['repost-of']?.length ? 'repost' : 'post';
  for (const url of strings(p.syndication)) {
   result.add(identity('post',url,actors));
   result.add(identity(kind,url,actors));
  }
  for (const url of strings(p['pesos-source'])) result.add(`source:${url}`);
  for (const url of strings(p['like-of'])) result.add(identity('like',url,actors));
  for (const url of strings(p['repost-of'])) result.add(identity('repost',url,actors));
 }
 return result;
}
export function alreadyRepresented(activity: Activity, keys: Set<string>, actors: Record<string,string> = {}): boolean {
 // Likes and reposts of a site's own post (including its syndicated copies)
 // must not create another site entry. Other actions keep separate identities.
 if (activity.kind !== 'post' && keys.has(identity('post',activity.target ?? activity.url,actors))) return true;
 return keys.has(`source:${activity.id}`) || keys.has(identity(activity.kind,activity.target ?? activity.url,actors)) || keys.has(identity(activity.kind,activity.url,actors));
}
function localTimestamp(value: string, timeZone: string): string {
 const parts = new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'longOffset'}).formatToParts(new Date(value));
 const get = (key: string) => parts.find(p=>p.type === key)?.value ?? '';
 return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}${get('timeZoneName').replace('GMT','') || '+00:00'}`;
}
export async function activityDocument(activity: Activity, timeZone: string, occupied: Iterable<string> = []): Promise<{path:string;content:string}> {
 const date = localTimestamp(activity.published,timeZone);
 const folder = activity.kind === 'like' ? 'likes' : activity.kind === 'repost' ? 'reposts' : activity.properties['in-reply-to'] ? 'replies' : activity.properties.photo ? 'photos' : activity.properties.video ? 'videos' : 'notes';
 const properties: Properties = {...activity.properties,published:[date],'pesos-source':[activity.id]};
 if (activity.kind === 'post' || (activity.kind === 'repost' && activity.url !== activity.target)) properties.syndication = [activity.url];
 if (activity.dateSource) properties['pesos-date-source'] = [activity.dateSource];
 if (activity.target) properties[activity.kind === 'like' ? 'like-of' : 'repost-of'] = [activity.target];
 // Deliberately omit mp-syndicate-to: imports must never be syndicated back out.
 const target = new URL(activity.target ?? activity.url);
 const id = target.pathname.replace(/\/$/,'').split('/').pop() ?? '';
 if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid social post ID');
 // Permalinks omit folders, so detect collisions across every post type.
 const used = new Set([...occupied].map(path=>path.split('/').pop()));
 let slug = id;
 const prefix = date.slice(0,10);
 if (used.has(`${prefix}-${slug}.md`)) slug = `${id}-${activity.kind}`;
 if (used.has(`${prefix}-${slug}.md`)) slug = `${id}-${activity.kind}-${target.hostname.replace(/[^a-zA-Z0-9-]/g,'-')}`;
 const base = slug;
 for(let n=2;used.has(`${prefix}-${slug}.md`);n++) slug = `${base}-${n}`;
 return {path:`${folder}/${date.slice(0,10)}-${slug}.md`,content:createDocument(properties)};
}

/** Bound concurrent reads and finish in-flight work before releasing the scan lease. */
async function mapReads<T,R>(items: T[], read: (item:T)=>Promise<R>): Promise<R[]> {
 const results = new Array<R>(items.length);
 let next = 0;
 let failure: {error:unknown} | undefined;
 await Promise.all(Array.from({length:Math.min(4,items.length)},async()=>{
  while (!failure && next < items.length) {
   const index = next++;
   try { results[index] = await read(items[index]); }
   catch (error) { failure ??= {error}; }
  }
 }));
 if (failure) throw failure.error;
 return results;
}

const REASONS = ['Public DNS lookup failed', 'Public DNS has no addresses', 'DNS destination is not public', 'Public fetch timed out', 'Public fetch failed', 'Response exceeds body limit', 'Syndication outcome pending reconciliation', 'Import checkpoint raced', 'Import commit conflicted or outcome unknown', 'Import commit unavailable', 'Incomplete content listing', 'Content index exceeds safety limit', 'Unable to resolve Bluesky identity', 'No import providers configured'];
const FILE = /^[^/]+\/\d{4}-\d{2}-\d{2}-[^/]+\.md$/;

/**
 * One run: index the site's posts, read the newest page of each feed (and one older page
 * while a backfill is under way), and write what is new in one all-or-nothing change.
 * A few posts come in per run, so a long history arrives over many runs.
 */
export async function processImport(config: ImportConfig, dependencies: ImportDependencies = {}): Promise<ImportResult> {
	const result: ImportResult = { imported: 0, merged: 0, skipped: 0, feeds: 0, failedFeeds: 0, dryRun: !!dependencies.dryRun };
	const bucket = config.state;
	const store = config.store;
	const now = dependencies.now ?? Date.now;
	const fetcher: PublicFetcher = dependencies.fetcher ?? ((url, init) => safePublicFetch(url, init));
	const started = now();
	let stage = 'lease';
	let requests = 0;
	let indexed = 0;
	const diagnostic = (event: string, error?: unknown, extra: Record<string, unknown> = {}) => {
		// Never pass on arbitrary exception text, URLs, headers or upstream response bodies.
		const code = error instanceof UpstreamError ? 'upstream_status' : error instanceof DeliveryError ? 'public_fetch' : error instanceof ContentStoreError ? `store_${error.outcome}` : error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : error ? 'internal' : undefined;
		const reason = error instanceof Error && REASONS.includes(error.message) ? error.message : undefined;
		config.log?.({ event, stage, elapsedMs: now() - started, requests, indexed, ...(code ? { code } : {}), ...(reason ? { reason } : {}), ...(error instanceof UpstreamError ? { status: error.status } : {}), ...extra });
	};
	const progress = (next: string) => { stage = next; diagnostic('import_stage'); };
	const deadline = AbortSignal.timeout(7 * 60_000);
	const request: GetJson = async (url, headers = {}) => {
		const target = publicUrl(url);
		requests++;
		try {
			const response = await fetcher(url, { headers: { Accept: 'application/json', ...headers }, cache: 'no-store', redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(15_000)]) });
			if (!response.ok) throw new UpstreamError(response.status);
			return { data: await response.json(), link: response.headers.get('link') ?? undefined };
		} catch (error) { diagnostic('import_request_failed', error, { host: target.hostname }); throw error; }
	};
	const leaseKey = 'private/pesos/lease.json';
	const previous = await bucket.get(leaseKey);
	if (previous && (await previous.json<{ until: number }>()).until > now()) return { ...result, busy: true };
	const lease = await bucket.put(leaseKey, JSON.stringify({ until: now() + 8 * 60_000 }), { onlyIf: previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: '*' } });
	if (!lease) return { ...result, busy: true };
	try {
		if (!config.mastodon && !config.bluesky) throw new Error('No import providers configured');
		progress('content_head');
		const head = await store.head();
		progress('content_listing');
		const listed = await store.paths();
		if (!listed) throw new Error('Incomplete content listing');
		const folders = new Set(Object.values(POST_TYPE_PLURALS));
		const files = [...listed].filter(path => folders.has(path.split('/')[0]) && FILE.test(path)).sort();
		if (files.length > 5000) throw new Error('Content index exceeds safety limit');
		progress('content_index');
		// The index is kept with the store revision it was read at, and reused until that moves.
		const indexKey = 'private/pesos/index.json';
		const cached = await bucket.get(indexKey);
		const kept = cached ? await cached.json<{ head: string; me: string; entries: IndexEntry[] }>() : undefined;
		let entries: IndexEntry[];
		if (kept && kept.head === head && kept.me === config.me) entries = kept.entries;
		else {
			entries = [];
			for (let start = 0; start < files.length; start += 200) {
				for (const file of await store.readMany(files.slice(start, start + 200))) {
					const [folder, name] = file.path.split('/');
					entries.push({ path: file.path, sha: file.sha, properties: readDocument(file.content).properties, permalink: new URL(getPostPermalink(parsePost(file.content, folder, name)), config.me).href });
				}
				diagnostic('import_progress');
			}
			await bucket.put(indexKey, JSON.stringify({ head, me: config.me, entries }));
		}
		indexed = entries.length;
		progress('bluesky_handles');
		const actors: Record<string, string> = {};
		const handles = new Set<string>();
		for (const entry of entries) for (const values of Object.values(entry.properties)) for (const url of strings(values)) {
			const handle = url.match(/^https:\/\/bsky.app\/profile\/([^/]+)\/post\//)?.[1];
			if (handle && !handle.startsWith('did:')) handles.add(handle.toLowerCase());
		}
		const blue = config.bluesky;
		if (blue) handles.add(blue.identifier.toLowerCase());
		for (const handle of handles) {
			if (handle.startsWith('did:')) { actors[handle] = handle; continue; }
			const key = `private/pesos/handles/${await digest(handle)}.json`;
			const known = await bucket.get(key);
			if (known) { actors[handle] = (await known.json<{ did: string }>()).did; continue; }
			const { data } = await request(`https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`);
			if (typeof data.did !== 'string') throw new Error('Unable to resolve Bluesky identity');
			actors[handle] = data.did;
			await bucket.put(key, JSON.stringify({ did: data.did }));
		}
		progress('mastodon_aliases');
		let mastodonAliasesReady = true;
		try {
			// A Mastodon server's own URL for a post from elsewhere carries a different id from
			// the author's canonical URL. Resolve those before comparing likes and reposts.
			for (const entry of entries) for (const url of [...strings(entry.properties['like-of']), ...strings(entry.properties['repost-of']), ...strings(entry.properties.syndication)]) {
				let parsed: URL;
				try { parsed = publicUrl(url); } catch { continue; }
				const match = parsed.pathname.match(/^\/(?:@[^/]+\/|users\/[^/]+\/statuses\/|web\/statuses\/)(\d+)\/?$/);
				if (!match) continue;
				const alias = parsed.origin + parsed.pathname.replace(/\/$/, '');
				const key = `private/pesos/aliases/${await digest(alias)}.json`;
				const known = await bucket.get(key);
				if (known) { actors[alias] = (await known.json<{ url: string }>()).url; continue; }
				try {
					const { data } = await request(`${parsed.origin}/api/v1/statuses/${match[1]}`);
					const canonical = publicUrl(data.url).href;
					actors[alias] = canonical;
					await bucket.put(key, JSON.stringify({ url: canonical }));
				} catch (error) {
					// A deleted original cannot appear in a current feed. Other errors must retry
					// rather than assume two different URLs are different posts.
					if (!(error instanceof UpstreamError) || ![404, 410].includes(error.status)) throw error;
				}
			}
		} catch (error) {
			// Unresolved Mastodon identities pause that network, not Bluesky, and leave its
			// checkpoints alone rather than risk importing twice.
			mastodonAliasesReady = false;
			result.failedFeeds++;
			diagnostic('import_feed_failed', error, { feed: 'mastodon:aliases' });
		}
		progress('syndication_receipts');
		const keys = indexIdentities(entries, actors);
		// A post the site sent out can reach the network before the site records where it went.
		// Never import in that gap.
		await mapReads(entries.flatMap(entry => (['mastodon', 'bluesky'] as const).map(service => ({ entry, service }))), async ({ entry, service }) => {
			const receipt = await bucket.get(`private/syndication/${await digest(`${entry.permalink}\0${service}`)}.json`);
			if (!receipt) return;
			const data = await receipt.json<{ status: string; url?: string; parts?: { url?: unknown }[] }>();
			if (data.status === 'sending') throw new Error('Syndication outcome pending reconciliation');
			if (data.url) {
				const kind = entry.properties['like-of']?.length ? 'like' : entry.properties['repost-of']?.length ? 'repost' : 'post';
				keys.add(identity('post', data.url, actors));
				keys.add(identity(kind, data.url, actors));
			}
			// Every post of a syndicated thread is this entry, not a new note of its own.
			for (const part of data.parts ?? []) if (typeof part.url === 'string') keys.add(identity('post', part.url, actors));
		});
		progress('feed_setup');
		const stored = await bucket.get('private/pesos/state.json');
		const state: State = stored ? await stored.json<State>() : { feeds: {} };
		const feeds: { name: string; page: (cursor?: string) => Promise<Page> }[] = [];
		const mastodon = config.mastodon;
		const content = { breaks: !!config.markdownLineBreaks };
		if (mastodon && mastodonAliasesReady) {
			try {
				const base = publicUrl(mastodon.instance).origin;
				const account = (await request(`${base}/api/v1/accounts/verify_credentials`, { Authorization: `Bearer ${mastodon.token}` })).data;
				if (typeof account.id !== 'string') throw new Error('Invalid Mastodon identity');
				// A boost arrives in the statuses feed, so reposts are filtered as they are read.
				for (const kind of ['post', ...(config.likes ? ['like'] : [])] as ('post' | 'like')[]) feeds.push({ name: `mastodon:${kind}`, page: cursor => mastodonPage(request, base, mastodon.token, account.id, kind, cursor, new Date(now()).toISOString(), content) });
			} catch (error) {
				result.failedFeeds++;
				diagnostic('import_feed_failed', error, { feed: 'mastodon:identity' });
			}
		}
		if (blue) for (const kind of ['post', ...(config.likes ? ['like'] : []), ...(config.reposts ? ['repost'] : [])] as Activity['kind'][]) feeds.push({ name: `bluesky:${kind}`, page: cursor => blueskyPage(request, publicUrl(blue.service).origin, actors[blue.identifier.toLowerCase()], kind, cursor, content) });
		const setBlueskySyndicationUrl = blueskySyndicationUrls(request);
		const images = dependencies.dryRun ? undefined : mediaImageStore(config.media, config.me);
		const imageFetch: PublicFetcher = (url, init) => fetcher(url, init);
		const additions: { path: string; content: string }[] = [];
		const updates = new Map<string, { path: string; content: string }>();
		for (const feed of feeds) {
			progress(feed.name);
			try {
				let full = false;
				let feedImports = 0;
				const checkpoint = state.feeds[feed.name] ?? { pending: [], seen: [] };
				const seen = new Set(checkpoint.seen);
				const pending = [...checkpoint.pending];
				// Check the newest page every run, while working through older pages one at a time.
				const cursors: (string | undefined)[] = [undefined, ...(pending.length ? [pending.shift()!] : [])];
				for (const cursor of cursors) {
					const page = await feed.page(cursor);
					const fresh = page.ids.some(id => !seen.has(id));
					for (const activity of page.activities) {
						if (seen.has(activity.id)) continue;
						if (activity.kind === 'repost' && !config.reposts) { result.skipped++; seen.add(activity.id); continue; }
						if (alreadyRepresented(activity, keys, actors)) { result.skipped++; seen.add(activity.id); continue; }
						// Leave room for every feed during a long backfill.
						if (feedImports >= 2 || additions.length + updates.size >= 12) { full = true; break; }
						if (activity.service === 'bluesky' && activity.kind === 'post' && !await blueskyPublic(request, activity.id)) { result.skipped++; seen.add(activity.id); continue; }
						await setBlueskySyndicationUrl(activity);
						const match = duplicateOriginal(activity, [...entries, ...additions.map(file => ({ path: file.path, sha: '', permalink: '', properties: readDocument(file.content).properties }))]);
						if (match) {
							// The same words posted on another network join the post already here.
							const staged = additions.find(file => file.path === match.path);
							let content = staged?.content ?? updates.get(match.path)?.content;
							if (content === undefined) {
								const file = await store.read(match.path);
								if (!file || file.sha !== match.sha) throw new ContentStoreError('conflict');
								content = file.content;
							}
							content = updateDocument(content, { add: { 'pesos-source': [activity.id], syndication: [activity.url] } });
							if (staged) staged.content = content;
							else { updates.set(match.path, { path: match.path, content }); match.properties = readDocument(content).properties; }
							keys.add(`source:${activity.id}`);
							keys.add(identity('post', activity.url, actors));
							seen.add(activity.id);
							feedImports++; result.merged++;
							continue;
						}
						if (activity.kind === 'post') {
							activity.properties = await archivePhotoProperties(activity.properties, images, imageFetch);
							// Link card thumbnails are only ever shown from saved copies; without one the card keeps its text.
							activity.properties = await archiveLinkPreviewProperties(activity.properties, images, imageFetch);
						}
						additions.push(await activityDocument(activity, config.timeZone, [...entries, ...additions].map(file => file.path)));
						feedImports++;
						keys.add(`source:${activity.id}`);
						keys.add(identity(activity.kind, activity.target ?? activity.url, actors));
						seen.add(activity.id);
					}
					if (full) break;
					for (const id of page.ids) seen.add(id);
					if (page.cursor && fresh && page.cursor !== cursor && !pending.includes(page.cursor)) pending.push(page.cursor);
				}
				// A page only partly imported is read again next time; identities make that safe.
				if (full) continue;
				state.feeds[feed.name] = { pending, seen: [...seen] };
				result.feeds++;
			} catch (error) {
				result.failedFeeds++;
				diagnostic('import_feed_failed', error, { feed: feed.name });
			}
		}
		progress('content_commit');
		const changes = [...updates.values(), ...additions];
		if (changes.length && !dependencies.dryRun) {
			// Written against the exact revision the index was read at. A post made on the site
			// in the meantime refuses the write, and the next run starts from a fresh index.
			try { await store.writeMany(changes, { expectedHead: head, message: `Import ${additions.length} and consolidate ${result.merged} social activities (PESOS)` }); }
			catch (error) {
				if (error instanceof ContentStoreError && error.outcome === 'unavailable') throw new Error('Import commit unavailable');
				throw new Error('Import commit conflicted or outcome unknown');
			}
		}
		progress('checkpoint');
		if (!dependencies.dryRun) {
			const saved = await bucket.put('private/pesos/state.json', JSON.stringify(state), { onlyIf: stored ? { etagMatches: stored.etag } : { etagDoesNotMatch: '*' } });
			if (!saved) throw new Error('Import checkpoint raced');
		}
		result.imported = additions.length;
		diagnostic('import_complete', undefined, { ...result });
		return result;
	} catch (error) {
		diagnostic('import_failed', error);
		throw error;
	} finally {
		// Keep the lease object and expire it conditionally; never delete a successor's lease.
		await bucket.put(leaseKey, JSON.stringify({ until: 0 }), { onlyIf: { etagMatches: lease.etag } });
	}
}
