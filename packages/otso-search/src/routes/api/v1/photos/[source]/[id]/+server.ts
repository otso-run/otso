import { readFile } from 'node:fs/promises';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { isPhotoSource, photoFile, PhotoUnavailable, SIZES, type PhotoSize } from '$lib/server/photos/thumbs';

// The picture for an Apple Photos or Google Photos entry, as a JPEG.
export const GET: RequestHandler = ({ request, params, url }) =>
  handle(async () => {
    await authorize(request, 'read');
    if (!isPhotoSource(params.source)) throw new ApiError(404, 'not_found', 'This source has no photos.');
    const size = (url.searchParams.get('size') ?? 'thumb') as PhotoSize;
    if (!(size in SIZES)) throw new ApiError(400, 'bad_request', 'size must be thumb or large.');
    let file: string;
    try {
      file = await photoFile(params.source, params.id, size);
    } catch (err) {
      if (err instanceof PhotoUnavailable) throw new ApiError(404, 'not_found', err.message);
      throw err;
    }
    return new Response(new Uint8Array(await readFile(file)), {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=2592000, immutable', 'X-Content-Type-Options': 'nosniff' }
    });
  });
