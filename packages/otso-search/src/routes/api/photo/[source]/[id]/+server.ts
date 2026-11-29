import { error } from '@sveltejs/kit';
import { readFile } from 'node:fs/promises';
import type { RequestHandler } from './$types';
import { isPhotoSource, photoFile, PhotoUnavailable, SIZES, type PhotoSize } from '$lib/server/photos/thumbs';

/**
 * A photo as a JPEG: /api/photo/<source>/<external id>?size=thumb|large.
 * The id is the record's external id, which survives a reindex, so the
 * browser can keep the picture for a long time.
 */
export const GET: RequestHandler = async ({ params, url }) => {
  if (!isPhotoSource(params.source)) throw error(404, 'This source has no photos');
  const size = (url.searchParams.get('size') ?? 'thumb') as PhotoSize;
  if (!(size in SIZES)) throw error(400, 'size must be thumb or large');
  try {
    const file = await photoFile(params.source, params.id, size);
    return new Response(new Uint8Array(await readFile(file)), {
      headers: {
        'content-type': 'image/jpeg',
        'cache-control': 'private, max-age=2592000, immutable'
      }
    });
  } catch (err) {
    if (err instanceof PhotoUnavailable) {
      return new Response(JSON.stringify({ error: { code: err.reason, message: err.message } }), {
        status: err.reason === 'no-access' ? 503 : 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
      });
    }
    console.error('[api/photo]', err);
    throw error(500, 'The photo could not be read');
  }
};
