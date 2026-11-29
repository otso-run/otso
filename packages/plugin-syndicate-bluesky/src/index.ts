/**
 * Posts to one Bluesky (AT Protocol) account with an app password, made in the Bluesky app
 * under Settings, Privacy and security, App passwords.
 *
 * Each post is written with `putRecord` under a record key worked out from the post itself,
 * so a retry rewrites the same record and can never post twice.
 */
import {
	DeliveryError, SYNDICATION_TARGETS, SYNDICATORS, checkDeliveryResponse, definePlugin, mediaForPart, partKey, publicUrl, syndicationThread,
	type PhotoLimits, type PreparedPhoto, type PublicFetcher, type SentPart, type SyndicationPost, type Syndicator, type ThreadProgress
} from '@otso/core';

/** app.bsky.embed.images: four images, each at most 1,000,000 bytes, alt text of 2,000 graphemes. */
export const BLUESKY_PHOTOS: PhotoLimits = { count: 4, alt: 2000, bytes: 1_000_000, types: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] };
export const BLUESKY_LIMITS = { characters: 300, bytes: 3000 };
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

function origin(value: string): string {
	const url = publicUrl(value); if (url.pathname !== '/' || url.search || url.hash) throw new DeliveryError('Provider must be an HTTPS origin', false); return url.origin;
}

/** Sends one request to the account's server, authorized for this account. */
export interface BlueskyAgent {
	did: string;
	/** Shown in post URLs; the DID when the handle is not verified. */
	handle: string;
	/** The origin requests go to. */
	service: string;
	fetch(url: string, init: RequestInit & { method: string }): Promise<Response>;
}

/** The app-password agent: `com.atproto.server.createSession` on the configured service. */
export async function passwordAgent(service: string, identifier: string, password: string, fetcher: PublicFetcher): Promise<BlueskyAgent> {
	const base = origin(service);
	const response = await fetcher(base + '/xrpc/com.atproto.server.createSession', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identifier, password }) });
	checkDeliveryResponse(response);
	let session: Record<string, unknown>;
	try { session = await response.json() as Record<string, unknown>; } catch { throw new DeliveryError('Invalid provider response', true); }
	if (typeof session.did !== 'string' || !/^did:(plc:[a-z0-9]+|web:[A-Za-z0-9.:%_-]+)$/.test(session.did) || typeof session.accessJwt !== 'string') throw new DeliveryError('Invalid Bluesky session', true);
	const token = session.accessJwt;
	// Readers expect handle URLs; the DID form is the fallback when the handle is unverified.
	const handle = typeof session.handle === 'string' && session.handle !== 'handle.invalid' && HANDLE.test(session.handle) ? session.handle : session.did;
	return {
		did: session.did, handle, service: base,
		fetch: (url, init) => fetcher(url, { ...init, redirect: 'manual', headers: { ...Object.fromEntries(new Headers(init.headers)), authorization: `Bearer ${token}` } })
	};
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

/**
 * Send a post, or a thread as one reply chain. With progress, every sent post is saved before
 * the next goes out, and a retry continues after the last saved one.
 */
export async function sendToBluesky(account: { service: string; identifier: string; password: string }, post: SyndicationPost, fetcher: PublicFetcher, progress?: ThreadProgress): Promise<string> {
	if (!post.idempotencyKey || !Number.isFinite(Date.parse(post.published))) throw new DeliveryError('Invalid publication metadata', false);
	const texts = syndicationThread(post, BLUESKY_LIMITS);
	const parts: SentPart[] = [...(progress?.parts ?? [])].slice(0, texts.length);
	const agent = await passwordAgent(account.service, account.identifier, account.password, fetcher);
	const resolved = new Map<string, string>();
	const published = Date.parse(post.published);
	for (let index = parts.length; index < texts.length; index++) {
		parts.push(await sendBlueskyPost(agent, post, texts, index, parts, published, fetcher, resolved));
		if (texts.length > 1) await progress?.save(parts);
	}
	return parts[0].url;
}

export interface BlueskySettings { service: string; identifier: string; password: string }

export const blueskySyndicator = definePlugin<BlueskySettings>({
	manifest: {
		id: 'syndicate-bluesky', kind: 'syndicator', version: '0.1.0', name: 'Bluesky',
		description: 'Posts to a Bluesky account with a link back, links and mentions, photos with alt text, and threads.',
		// The account's server comes from settings, and may be self-hosted.
		capabilities: ['net:*', 'secrets:read'],
		settings: {
			service: { type: 'url', title: 'Account server', default: 'https://bsky.social', description: 'Change this only when the account lives on another AT Protocol server.' },
			identifier: { type: 'string', title: 'Handle', description: 'The account\'s handle, such as you.example.com.' },
			password: { type: 'secret', title: 'App password', description: 'From Settings, Privacy and security, App passwords. Never the account password.' }
		},
		provides: { syndicateTo: ['bluesky'], slots: ['syndicators', 'syndication-targets'] }
	},
	setup(kit) {
		const account = { service: origin(kit.settings.service), identifier: kit.settings.identifier, password: kit.settings.password };
		const syndicator: Syndicator = {
			id: 'bluesky', name: 'Bluesky', photos: BLUESKY_PHOTOS,
			origins: () => ['https://bsky.app'],
			send: (post, options) => sendToBluesky(account, post, options.fetcher, options.progress)
		};
		kit.provide(SYNDICATORS, syndicator);
		kit.provide(SYNDICATION_TARGETS, { id: 'bluesky', name: 'Bluesky', limits: { characters: BLUESKY_LIMITS.characters, 'link-length': 'actual' } });
	}
});
export default blueskySyndicator;
