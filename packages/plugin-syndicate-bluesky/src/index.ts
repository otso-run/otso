/**
 * Posts to one Bluesky (AT Protocol) account. You connect it by signing in from your account
 * page, or give it an app password made in the Bluesky app under Settings, Privacy and
 * security, App passwords, or both: the app password is then the fallback when the
 * connection stops working.
 *
 * Each post is written with `putRecord` under a record key worked out from the post itself,
 * so a retry rewrites the same record and can never post twice.
 */
import {
	CONNECTIONS, DeliveryError, SYNDICATION_TARGETS, SYNDICATORS, checkDeliveryResponse, definePlugin, mediaForPart, partKey, publicUrl, safePublicFetch, syndicationThread,
	type Connection, type PhotoLimits, type PreparedPhoto, type PublicFetcher, type SentPart, type SyndicationPost, type Syndicator, type ThreadProgress
} from '@otso/core';
import {
	CLIENT_METADATA_PATH, HANDLE, OAuthUnavailable, blueskyAgent, blueskyOAuthConfig, clientMetadata, connectionStatus, disconnect, fallbackAgent, finishConnect, notePosted, startConnect,
	type BlueskyAccount, type BlueskyAgent
} from './oauth';

export {
	BLUESKY_SCOPE, OAuthUnavailable, blueskyAgent, blueskyOAuthConfig, clientMetadata, connectionStatus, disconnect, finishConnect, passwordAgent, startConnect,
	type BlueskyAccount, type BlueskyAgent, type BlueskyConnection, type BlueskyOAuthConfig
} from './oauth';

/** app.bsky.embed.images: four images, each at most 1,000,000 bytes, alt text of 2,000 graphemes. */
export const BLUESKY_PHOTOS: PhotoLimits = { count: 4, alt: 2000, bytes: 1_000_000, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] };
export const BLUESKY_LIMITS = { characters: 300, bytes: 3000 };

function origin(value: string): string {
	const url = publicUrl(value); if (url.pathname !== '/' || url.search || url.hash) throw new DeliveryError('Provider must be an HTTPS origin', false); return url.origin;
}

/** Upload photos as Bluesky blobs and describe them as an images embed. */
export async function blueskyImagesEmbed(base: string, send: BlueskyAgent['fetch'], photos: PreparedPhoto[]): Promise<Record<string, unknown>> {
	const images = [];
	for (const photo of photos) {
		const response = await send(base + '/xrpc/com.atproto.repo.uploadBlob', { method: 'POST', headers: { 'content-type': photo.type }, body: photo.bytes });
		checkDeliveryResponse(response);
		let result: { blob?: unknown };
		try { result = await response.json() as typeof result; } catch { throw new DeliveryError('Invalid Bluesky blob response', true); }
		if (!result.blob || typeof result.blob !== 'object') throw new DeliveryError('Bluesky did not return a blob', true);
		images.push({ alt: photo.alt, image: result.blob, ...(photo.width && photo.height ? { aspectRatio: { width: photo.width, height: photo.height } } : {}) });
	}
	return { $type: 'app.bsky.embed.images', images };
}

const blueskyDid=/^did:(plc:[a-z0-9]+|web:[A-Za-z0-9.:%_-]+)$/;
async function blueskyFacets(text:string,base:string,fetcher:PublicFetcher,resolved:Map<string,string>) {
 const encoder=new TextEncoder();
 const facets: {index:{byteStart:number;byteEnd:number};features:Record<string,string>[]}[] = [];
 const linkRanges: {start:number;end:number}[] = [];
 for (const match of text.matchAll(/https?:\/\/[^\s<>"\u201c\u201d]+/gi)) {
  let value = match[0].replace(/[.,;:!?]+$/, '');
  // Keep balanced parentheses in URLs, but exclude surrounding prose punctuation.
  while (/[)\]}]$/.test(value)) {
   const close = value.at(-1)!;
   const open = {')':'(',']':'[','}':'{'}[close as ')' | ']' | '}'];
   if (value.split(close).length <= value.split(open).length) break;
   value = value.slice(0,-1).replace(/[.,;:!?]+$/, '');
  }
  let uri: string;
  try { const url = new URL(value); if (!url.hostname || url.username || url.password) continue; uri = url.href; } catch { continue; }
  const start = match.index!, end = start + value.length;
  linkRanges.push({start,end});
  facets.push({index:{byteStart:encoder.encode(text.slice(0,start)).length,byteEnd:encoder.encode(text.slice(0,end)).length},features:[{$type:'app.bsky.richtext.facet#link',uri}]});
 }
 for (const match of text.matchAll(/(?:^|[\s(—])@([a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,})(?![\w@-])/g)) {
  const start = match.index! + match[0].lastIndexOf('@');
  if (linkRanges.some(range => start >= range.start && start < range.end)) continue;
  const handle = match[1];
  if (!resolved.has(handle)) {
   const response = await fetcher(base+'/xrpc/com.atproto.identity.resolveHandle?handle='+encodeURIComponent(handle), {redirect:'manual'});
   checkDeliveryResponse(response);
   const result = await response.json() as {did?:string};
   if (!result.did || !blueskyDid.test(result.did)) throw new DeliveryError('Could not resolve Bluesky mention',false);
   resolved.set(handle,result.did);
  }
  facets.push({index:{byteStart:encoder.encode(text.slice(0,start)).length,byteEnd:encoder.encode(text.slice(0,start+handle.length+1)).length},features:[{$type:'app.bsky.richtext.facet#mention',did:resolved.get(handle)!}]});
 }
 return facets.sort((a,b)=>a.index.byteStart-b.index.byteStart);
}
/** A deterministic record key, so an ambiguous retry updates the same record. */
async function blueskyRecordKey(key:string,published:number):Promise<string> {
 const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key)));
 // A valid TID has 53 timestamp bits and 10 clock bits. Fill the unavailable
 // sub-millisecond precision and clock identifier deterministically from the job.
 const subMillisecond=((hash[0]<<8)|hash[1])%1000;
 const micros=BigInt(published)*1000n+BigInt(subMillisecond);
 if(micros<0n || micros>=(1n<<53n)) throw new DeliveryError('Published timestamp is outside TID range',false);
 let tid=(micros<<10n)|BigInt(((hash[2]<<8)|hash[3])&1023);
 const alphabet='234567abcdefghijklmnopqrstuvwxyz';let rkey='';
 for(let i=0;i<13;i++){rkey=alphabet[Number(tid&31n)]+rkey;tid>>=5n;}
 return rkey;
}
/** Send one post of a Bluesky thread as a `putRecord` on the account's PDS. */
async function sendBlueskyPost(agent:BlueskyAgent,post:SyndicationPost,texts:string[],index:number,parts:SentPart[],published:number,fetcher:PublicFetcher,resolved:Map<string,string>):Promise<SentPart> {
 const base=origin(agent.service);
 const text=texts[index];
 const rkey=await blueskyRecordKey(partKey(post.idempotencyKey,index),published+index);
 const facets=await blueskyFacets(text,base,fetcher,resolved);
 // Replies point at the thread's first post and the post right before them.
 const reply=index?{root:{uri:parts[0].id,cid:parts[0].cid},parent:{uri:parts[index-1].id,cid:parts[index-1].cid}}:undefined;
 const createdAt=index?new Date(published+index).toISOString():post.published;
 const media=mediaForPart(post,index,texts.length);
 const embed=media.length ? await blueskyImagesEmbed(base,agent.fetch,media) : undefined;
 const response=await agent.fetch(base+'/xrpc/com.atproto.repo.putRecord',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({repo:agent.did,collection:'app.bsky.feed.post',rkey,validate:true,record:{$type:'app.bsky.feed.post',text,createdAt,facets,...(reply?{reply}:{}),...(embed?{embed}:{})}})});
 checkDeliveryResponse(response);
 let result:Record<string,unknown>;try{result=await response.json() as Record<string,unknown>;}catch{throw new DeliveryError('Invalid provider response',true);}
 if(index<texts.length-1 && typeof result.cid!=='string') throw new DeliveryError('Bluesky did not return a record CID',true);
 return {url:`https://bsky.app/profile/${agent.handle}/post/${rkey}`,id:`at://${agent.did}/app.bsky.feed.post/${rkey}`,...(typeof result.cid==='string'?{cid:result.cid}:{})};
}

/** The public AppView, which finds any post's current CID and resolves handles. */
export const BLUESKY_APPVIEW = 'https://public.api.bsky.app';
const RKEY = /^[a-zA-Z0-9._:~-]{1,512}$/;
/** The author and record key of a Bluesky post link (bsky.app) or AT URI, or nothing for any other address. */
export function blueskyPostAddress(value: string): { actor: string; rkey: string } | undefined {
	const at = value.match(/^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/?#]+)$/);
	if (at) return RKEY.test(at[2]) ? { actor: decodeURIComponent(at[1]).toLowerCase(), rkey: at[2] } : undefined;
	let url: URL; try { url = new URL(value); } catch { return undefined; }
	if (url.protocol !== 'https:' || !['bsky.app', 'www.bsky.app'].includes(url.hostname)) return undefined;
	const match = url.pathname.match(/^\/profile\/([^/]+)\/post\/([^/]+)\/?$/);
	if (!match || !RKEY.test(match[2])) return undefined;
	const actor = decodeURIComponent(match[1]).toLowerCase();
	return actor.startsWith('did:') ? (blueskyDid.test(actor) ? { actor, rkey: match[2] } : undefined) : HANDLE.test(actor) ? { actor, rkey: match[2] } : undefined;
}

/** The record a like or repost points at: the post's AT URI under its DID, and its current CID. */
export async function blueskySubject(address: { actor: string; rkey: string }, fetcher: PublicFetcher, appview = BLUESKY_APPVIEW): Promise<{ uri: string; cid: string }> {
	let did = address.actor;
	if (!did.startsWith('did:')) {
		const response = await fetcher(`${appview}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`, { redirect: 'manual' });
		if (response.status === 400) throw new DeliveryError('Bluesky has no account with that handle', false);
		checkDeliveryResponse(response);
		const result = await response.json().catch(() => ({})) as { did?: unknown };
		if (typeof result.did !== 'string' || !blueskyDid.test(result.did)) throw new DeliveryError('Could not resolve the Bluesky handle', true);
		did = result.did;
	}
	const uri = `at://${did}/app.bsky.feed.post/${address.rkey}`;
	const response = await fetcher(`${appview}/xrpc/app.bsky.feed.getPosts?uris=${encodeURIComponent(uri)}`, { redirect: 'manual' });
	checkDeliveryResponse(response);
	const result = await response.json().catch(() => ({})) as { posts?: { uri?: unknown; cid?: unknown }[] };
	const found = result.posts?.find(item => item.uri === uri);
	// A deleted post, or one only signed-in people can see, is not there.
	if (!found || typeof found.cid !== 'string') throw new DeliveryError('Bluesky could not find that post', false);
	return { uri, cid: found.cid };
}

/** Like or repost a Bluesky post as a record on the account, under a key worked out from the post so a retry rewrites it. */
async function sendBlueskyActivity(agent: BlueskyAgent, post: SyndicationPost, subject: { uri: string; cid: string }): Promise<string> {
	const base = origin(agent.service);
	const collection = post.activity!.kind === 'like' ? 'app.bsky.feed.like' : 'app.bsky.feed.repost';
	const rkey = await blueskyRecordKey(post.idempotencyKey, Date.parse(post.published));
	const response = await agent.fetch(base + '/xrpc/com.atproto.repo.putRecord', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo: agent.did, collection, rkey, validate: true, record: { $type: collection, subject, createdAt: post.published } }) });
	checkDeliveryResponse(response);
	await response.body?.cancel().catch(() => undefined);
	// A like has no page of its own: the copy is the post it likes.
	const [, did, , key] = subject.uri.slice('at://'.length).match(/^([^/]+)\/([^/]+)\/(.+)$/) ?? [];
	return `https://bsky.app/profile/${did}/post/${key}`;
}

/**
 * Send a post, or a thread as one reply chain. With progress, every sent post is saved before
 * the next goes out, and a retry continues after the last saved one.
 */
export async function sendToBluesky(account: BlueskyAccount, post: SyndicationPost, fetcher: PublicFetcher, progress?: ThreadProgress): Promise<string> {
	if (!post.idempotencyKey || !Number.isFinite(Date.parse(post.published))) throw new DeliveryError('Invalid publication metadata', false);
	const address = post.activity ? blueskyPostAddress(post.activity.url) : undefined;
	if (address) {
		// A like or repost of a Bluesky post is made there, not written out as text.
		const subject = await blueskySubject(address, fetcher);
		let agent: BlueskyAgent = await blueskyAgent(account, fetcher);
		let url: string;
		try { url = await sendBlueskyActivity(agent, post, subject); }
		catch (error) {
			if (!(error instanceof OAuthUnavailable) || agent.auth !== 'oauth') throw error;
			agent = await fallbackAgent(account, fetcher, error.message);
			url = await sendBlueskyActivity(agent, post, subject);
		}
		await notePosted(account, agent).catch(() => undefined);
		return url;
	}
	const texts = syndicationThread(post, BLUESKY_LIMITS);
	const parts: SentPart[] = [...(progress?.parts ?? [])].slice(0, texts.length);
	let agent: BlueskyAgent = await blueskyAgent(account, fetcher);
	const resolved = new Map<string, string>();
	const published = Date.parse(post.published);
	for (let index = parts.length; index < texts.length; index++) {
		try { parts.push(await sendBlueskyPost(agent, post, texts, index, parts, published, fetcher, resolved)); }
		catch (error) {
			// Refused mid-send: the record key is worked out from the post, so the app password rewrites the same record.
			if (!(error instanceof OAuthUnavailable) || agent.auth !== 'oauth') throw error;
			agent = await fallbackAgent(account, fetcher, error.message);
			index--; continue;
		}
		if (texts.length > 1) await progress?.save(parts);
	}
	await notePosted(account, agent).catch(() => undefined);
	return parts[0].url;
}

export interface BlueskySettings { service: string; identifier: string; password?: string; signIn: boolean }

export const blueskySyndicator = definePlugin<BlueskySettings>({
	manifest: {
		id: 'syndicate-bluesky', kind: 'syndicator', version: '0.2.0', name: 'Bluesky',
		description: 'Posts to a Bluesky account with a link back, links and mentions, photos with alt text, and threads. Likes and reposts of Bluesky posts are made as real likes and reposts.',
		// The account's server comes from settings, and may be self-hosted.
		capabilities: ['blob:state', 'net:*', 'secrets:read'],
		settings: {
			service: { type: 'url', title: 'Account server', default: 'https://bsky.social', description: 'Change this only when the account lives on another AT Protocol server and you use an app password.' },
			identifier: { type: 'string', title: 'Handle', description: 'The account\'s handle, such as you.example.com.' },
			signIn: { type: 'boolean', title: 'Connect by signing in', default: true, description: 'Offers a Connect button on your account page, which needs the IndieAuth server plugin. Turn off to use only the app password.' },
			password: { type: 'secret', title: 'App password', optional: true, description: 'From Settings, Privacy and security, App passwords. Never the account password. Not needed once you have connected by signing in; kept as the fallback if you set both.' }
		},
		provides: { syndicateTo: ['bluesky'], slots: ['syndicators', 'syndication-targets', 'connections'], routes: [CLIENT_METADATA_PATH] }
	},
	setup(kit) {
		const identifier = kit.settings.identifier.trim().replace(/^@/, '');
		if (!identifier.startsWith('did:') && !HANDLE.test(identifier)) throw new Error('syndicate-bluesky identifier must be a handle, such as you.example.com');
		const password = kit.settings.password?.trim() || undefined;
		if (!kit.settings.signIn && !password) throw new Error('syndicate-bluesky needs an app password when signing in is turned off');
		const oauth = kit.settings.signIn ? blueskyOAuthConfig(kit.me, kit.blob('state'), identifier) : undefined;
		const account: BlueskyAccount = { service: origin(kit.settings.service), identifier, ...(password ? { password } : {}), ...(oauth ? { oauth } : {}) };
		// Every request of the sign-in is checked against private address ranges, and goes through the kit.
		const fetcher: PublicFetcher = (url, init) => safePublicFetch(url, init, ((input: RequestInfo | URL, options?: RequestInit) => kit.fetch(String(input), options)) as typeof fetch);
		const syndicator: Syndicator = {
			id: 'bluesky', name: 'Bluesky', photos: BLUESKY_PHOTOS,
			origins: () => ['https://bsky.app'],
			send: (post, options) => sendToBluesky(account, post, options.fetcher, options.progress)
		};
		kit.provide(SYNDICATORS, syndicator);
		kit.provide(SYNDICATION_TARGETS, { id: 'bluesky', name: 'Bluesky', limits: { characters: BLUESKY_LIMITS.characters, 'link-length': 'actual' } });
		if (oauth) {
			// The authorization server reads this to learn who the client is; its URL is the client id.
			kit.route('GET', CLIENT_METADATA_PATH, async () => Response.json(await clientMetadata(oauth), { headers: { 'cache-control': 'public, max-age=600', 'access-control-allow-origin': '*' } }));
			const shown = async <T>(work: () => Promise<T>): Promise<T> => {
				try { return await work(); } catch (cause) { throw cause instanceof OAuthUnavailable ? new DeliveryError(cause.message, false) : cause; }
			};
			const connection: Connection = {
				id: 'bluesky', name: 'Bluesky',
				async status() {
					const status = await connectionStatus(oauth, !!password);
					return {
						connected: status.connected, ...(status.handle ? { account: status.handle, accountUrl: `https://bsky.app/profile/${status.handle}` } : {}),
						...(status.connectedAt ? { connectedAt: status.connectedAt } : {}), ...(status.lastPostAt ? { lastUsedAt: status.lastPostAt } : {}),
						...(status.broken ? { problem: status.broken.reason } : {}),
						...(status.fallback ? { note: 'The app password from settings was used instead.' } : !status.connected && password ? { note: 'Posts are sent with the app password from settings.' } : {})
					};
				},
				connect: binding => shown(() => startConnect(oauth, binding, fetcher)),
				finish: (query, binding) => shown(async () => { await finishConnect(oauth, query, binding, fetcher); }),
				disconnect: () => disconnect(oauth, fetcher)
			};
			kit.provide(CONNECTIONS, connection);
		}
	}
});
export default blueskySyndicator;
