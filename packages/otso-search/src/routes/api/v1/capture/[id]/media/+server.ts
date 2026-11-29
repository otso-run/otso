import { readFile } from 'fs/promises';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { captureMedia } from '$lib/server/capture';

// The photo or voice note saved with a capture.
export const GET: RequestHandler = ({ request, params }) =>
  handle(async () => {
    await authorize(request, 'read');
    const found = await captureMedia(params.id.toLowerCase());
    if (!found) throw new ApiError(404, 'not_found', 'This capture has no photo or recording.');
    const bytes = await readFile(found.path).catch(() => null);
    if (!bytes) throw new ApiError(404, 'not_found', 'The file for this capture is missing.');
    return new Response(bytes, { headers: { 'Content-Type': found.contentType, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
  });
