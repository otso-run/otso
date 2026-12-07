/** Reads a post's photos and fits them to a network's limits. */
import { DeliveryError, graphemeCount, publicUrl, safePublicFetch, type ImageResizer, type MediaStore, type PhotoLimits, type PreparedPhoto, type PublicFetcher, type SyndicationPhoto } from '@otso/core';

/** Where photos are read from, and what can shrink them. */
export interface PhotoSources {
 /** The site's own uploads; photos there are read without a network fetch. */
 media?: MediaStore;
 /** The site's origin, for uploads the site serves itself. */
 origin?: string;
 /** Shrinks photos too large for a network. Without it, such photos are refused. */
 images?: ImageResizer;
 /** Fetches photos hosted elsewhere. */
 fetcher?: PublicFetcher;
}
/** The network a photo is being fitted for. */
export interface PhotoTarget { name: string; photos: PhotoLimits }

const MAX_SOURCE_BYTES = 25 * 1024 * 1024;

/** The type an image's bytes say they are, whatever its address or header claims. */
export function sniffImageType(bytes: Uint8Array): string | undefined {
 const starts = (...magic: number[]) => magic.every((byte, index) => bytes[index] === byte);
 const text = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
 if (starts(255, 216, 255)) return 'image/jpeg';
 if (starts(137, 80, 78, 71, 13, 10, 26, 10)) return 'image/png';
 if (['GIF87a', 'GIF89a'].includes(text(0, 6))) return 'image/gif';
 if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'image/webp';
 if (text(4, 8) === 'ftyp' && /avif|avis/.test(text(8, 32))) return 'image/avif';
}

/** Width and height from the image header, so Bluesky can lay a photo out before it loads. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
 const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
 const type = sniffImageType(bytes);
 try {
  if (type === 'image/png') return { width: view.getUint32(16), height: view.getUint32(20) };
  if (type === 'image/gif') return { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  if (type === 'image/webp') {
   const chunk = String.fromCharCode(...bytes.slice(12, 16));
   if (chunk === 'VP8X') return { width: 1 + (view.getUint32(24, true) & 0xffffff), height: 1 + (view.getUint32(27, true) & 0xffffff) };
   if (chunk === 'VP8L') { const bits = view.getUint32(21, true); return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }; }
   if (chunk === 'VP8 ') return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (type === 'image/jpeg') {
   let offset = 2;
   while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) { offset++; continue; }
    const marker = bytes[offset + 1];
    // Start-of-frame markers carry the size; DHT (C4), JPG (C8) and DAC (CC) do not.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: view.getUint16(offset + 7), height: view.getUint16(offset + 5) };
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) { offset += marker === 0xff ? 1 : 2; continue; }
    offset += 2 + view.getUint16(offset + 2);
   }
  }
 } catch { /* A truncated header has no size; the photo still sends. */ }
}

/** The media store key a URL names, when the URL is one of the site's own uploads. */
function mediaKey(url: URL, sources: PhotoSources): string | undefined {
 const media = sources.media;
 if (!media || url.search) return;
 let key: string | undefined;
 if (media.baseUrl && url.origin === new URL(media.baseUrl).origin) key = decodeURIComponent(url.pathname.slice(1));
 else if (!media.baseUrl && sources.origin && url.origin === sources.origin && url.pathname.startsWith(media.path ?? '/media/')) key = media.prefix + decodeURIComponent(url.pathname.slice((media.path ?? '/media/').length));
 return key && !key.split('/').includes('..') ? key : undefined;
}

/** Read a photo: from the media store when it lives there, otherwise over the public Internet. */
async function readPhoto(url: string, sources: PhotoSources): Promise<Uint8Array<ArrayBuffer>> {
 publicUrl(url);
 const key = mediaKey(new URL(url), sources);
 const object = key ? await sources.media!.blobs.get(key) : null;
 if (object) {
  if (object.size > MAX_SOURCE_BYTES) throw new DeliveryError('A photo is larger than 25 MB', false);
  return new Uint8Array(await object.arrayBuffer());
 }
 const fetcher = sources.fetcher ?? ((target, init) => safePublicFetch(target, init, fetch, MAX_SOURCE_BYTES));
 const response = await fetcher(url, { headers: { accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif' } });
 if (!response.ok) throw new DeliveryError(`A photo could not be read (HTTP ${response.status})`, response.status >= 500 || response.status === 429);
 return new Uint8Array(await response.arrayBuffer());
}

/** Longest side to try, from a light touch to a small file; most photos fit at the first. */
const SHRINK_SIDES = [2048, 1600, 1280, 1024] as const;

/** Re-encode a photo as JPEG until it fits, keeping its aspect ratio. */
async function shrink(bytes: Uint8Array<ArrayBuffer>, target: PhotoTarget, images: ImageResizer | undefined): Promise<Uint8Array<ArrayBuffer>> {
 const maximum = target.photos.bytes;
 if (!images) throw new DeliveryError(`A photo is too large for ${target.name} and cannot be shrunk here`, false);
 for (const side of SHRINK_SIDES) {
  let output: Uint8Array<ArrayBuffer> | undefined;
  try {
   const result = await images.resize(bytes.buffer, { maxBytes: maximum, maxWidth: side, maxHeight: side, type: 'image/jpeg' });
   output = result ? new Uint8Array(result.bytes) : undefined;
  } catch { throw new DeliveryError(`A photo could not be shrunk for ${target.name}`, true); }
  if (output && output.length <= maximum) return output;
 }
 throw new DeliveryError(`A photo could not be made small enough for ${target.name}`, false);
}

/** Check the photos against the network's limits. Throws before anything is read or sent. */
export function checkPhotos(target: PhotoTarget, photos: SyndicationPhoto[]): void {
 const limits = target.photos;
 const name = target.name;
 // The limit is per post: a thread can carry more, a few on each post.
 const perPost = new Map<number, number>();
 for (const photo of photos) perPost.set(photo.post ?? 0, (perPost.get(photo.post ?? 0) ?? 0) + 1);
 if ([...perPost.values()].some(count => count > limits.count)) throw new DeliveryError(`${name} takes up to ${limits.count} photos per post`, false);
 for (const photo of photos) if (graphemeCount(photo.alt) > limits.alt) throw new DeliveryError(`${name} alt text is limited to ${limits.alt} characters`, false);
}

/** Read each photo and fit it to the network: its formats and its size per image. */
export async function preparePhotos(target: PhotoTarget, photos: SyndicationPhoto[], sources: PhotoSources): Promise<PreparedPhoto[]> {
 checkPhotos(target, photos);
 const limits = target.photos;
 return Promise.all(photos.map(async photo => {
  let bytes = await readPhoto(photo.url, sources);
  let type = sniffImageType(bytes);
  if (!type) throw new DeliveryError('A photo is not an image a network accepts', false);
  if (bytes.length > limits.bytes || !limits.types.includes(type)) { bytes = await shrink(bytes, target, sources.images); type = 'image/jpeg'; }
  return { bytes, type, alt: photo.alt.trim(), ...imageSize(bytes), ...(photo.post ? { post: photo.post } : {}) };
 }));
}

