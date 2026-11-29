import { expect, test } from 'bun:test';
import { memoryBlobStore, type ImageResizer, type MediaStore } from '@otso/core';
import { discoverWebmention, imageSize, preparePhotos, sendWebmention, sniffImageType } from '../src/index';

test('discovers Webmention endpoints from the Link header and from HTML, relative to the page', async () => {
	expect(await discoverWebmention('https://example.com/post', async () => new Response('', { headers: { link: '</mention>; rel="alternate webmention"' } }))).toBe('https://example.com/mention');
	expect(await discoverWebmention('https://example.com/post', async () => new Response('<LINK REL="webmention" href="/send?x=1&amp;y=2">'))).toBe('https://example.com/send?x=1&y=2');
	// An endpoint on a private address is refused before anything is sent to it.
	await expect(discoverWebmention('https://example.com/post', async () => new Response('<link rel="webmention" href="https://127.0.0.1/send">'))).rejects.toThrow();
});

test('no endpoint is permanent, and a failing endpoint is retried', async () => {
	await expect(sendWebmention('https://source.example/post', 'https://example.com', async () => new Response(''))).rejects.toMatchObject({ retryable: false });
	let calls = 0;
	await expect(sendWebmention('https://source.example/post', 'https://example.com', async (_url, init) => { calls++; if (!init?.method) return new Response('<a rel="webmention" href="/send">'); expect(String(init.body)).toContain('source=https%3A%2F%2Fsource.example%2Fpost'); return new Response('', { status: 503 }); })).rejects.toMatchObject({ retryable: true });
	expect(calls).toBe(2);
});

/** A PNG header of the given size, padded to `bytes`. */
function png(width: number, height: number, bytes = 64): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(bytes);
	data.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
	const view = new DataView(data.buffer);
	view.setUint32(16, width); view.setUint32(20, height);
	return data;
}
/** A JPEG with an APP0 segment before its SOF0 frame header. */
function jpeg(width: number, height: number, bytes = 64): Uint8Array<ArrayBuffer> {
	const data = new Uint8Array(bytes);
	data.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255]);
	return data;
}
const small = { name: 'Small', photos: { count: 4, alt: 2000, bytes: 1_000_000, types: ['image/jpeg', 'image/png'] } };
const roomy = { name: 'Roomy', photos: { count: 4, alt: 1500, bytes: 16 * 1024 * 1024, types: ['image/jpeg', 'image/png'] } };

test('image types and sizes are read from their headers', () => {
	expect(sniffImageType(png(1, 1))).toBe('image/png');
	expect(sniffImageType(jpeg(1, 1))).toBe('image/jpeg');
	expect(sniffImageType(new TextEncoder().encode('<svg></svg>'))).toBeUndefined();
	expect(imageSize(png(3024, 4032))).toEqual({ width: 3024, height: 4032 });
	expect(imageSize(jpeg(4000, 3000))).toEqual({ width: 4000, height: 3000 });
});

test('photos are read from the media store and fitted to each network', async () => {
	const blobs = memoryBlobStore();
	await blobs.put('publishing/a.png', png(800, 600)); await blobs.put('publishing/big.jpg', jpeg(6000, 4000, 2_000_000));
	const elsewhere: MediaStore = { blobs, prefix: 'publishing/', baseUrl: 'https://files.example.com/' };
	const never = async () => { throw new Error('must not fetch'); };
	const sources = { media: elsewhere, fetcher: never };
	const [first] = await preparePhotos(small, [{ url: 'https://files.example.com/publishing/a.png', alt: ' A dog ' }], sources);
	expect(first).toMatchObject({ type: 'image/png', alt: 'A dog', width: 800, height: 600 });

	// Uploads the site serves itself are found by the site's media path.
	const own = { media: { blobs, prefix: 'publishing/' }, origin: 'https://example.com', fetcher: never };
	expect((await preparePhotos(small, [{ url: 'https://example.com/media/a.png', alt: '' }], own))[0].width).toBe(800);

	// The second size tried fits; the first was still too large.
	const sizes = [1_200_000, 900_000]; const asked: unknown[] = [];
	const images: ImageResizer = { async resize(_bytes, options) { asked.push(options); return { bytes: jpeg(2048, 1536, sizes[asked.length - 1] ?? 10).buffer, type: 'image/jpeg' }; } };
	const [shrunk] = await preparePhotos(small, [{ url: 'https://files.example.com/publishing/big.jpg', alt: '' }], { ...sources, images });
	expect(shrunk.bytes.length).toBe(900_000); expect(shrunk.type).toBe('image/jpeg');
	expect(asked).toEqual([{ maxBytes: 1_000_000, maxWidth: 2048, maxHeight: 2048, type: 'image/jpeg' }, { maxBytes: 1_000_000, maxWidth: 1600, maxHeight: 1600, type: 'image/jpeg' }]);
	const [kept] = await preparePhotos(roomy, [{ url: 'https://files.example.com/publishing/big.jpg', alt: '' }], sources);
	expect(kept.bytes.length).toBe(2_000_000);

	await expect(preparePhotos(small, [{ url: 'https://files.example.com/publishing/big.jpg', alt: '' }], sources)).rejects.toMatchObject({ retryable: false });
	await expect(preparePhotos(roomy, [{ url: 'https://files.example.com/publishing/a.png', alt: 'x'.repeat(1501) }], sources)).rejects.toThrow('1500');
	await expect(preparePhotos(small, Array(5).fill({ url: 'https://files.example.com/publishing/a.png', alt: '' }), sources)).rejects.toThrow('up to 4');
});

test('a photo hosted elsewhere is fetched, and a file that is not an image is refused', async () => {
	const [photo] = await preparePhotos(small, [{ url: 'https://other.example/a.png', alt: '' }], { fetcher: async () => new Response(png(10, 20)) });
	expect(photo).toMatchObject({ width: 10, height: 20 });
	await expect(preparePhotos(small, [{ url: 'https://other.example/a.svg', alt: '' }], { fetcher: async () => new Response('<svg></svg>') })).rejects.toMatchObject({ retryable: false });
});
