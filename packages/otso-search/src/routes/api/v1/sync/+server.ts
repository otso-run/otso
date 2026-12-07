import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { startSync, syncState } from '$lib/server/control';

// The latest sync started from the app, while it runs and after.
export const GET: RequestHandler = ({ request }) =>
  handle(async () => {
    await authorize(request, 'read');
    return json({ sync: syncState() });
  });

// Start `otso sync`. Body: {} for this Mac's chosen sources, or { "sources": ["lastfm"] }.
export const POST: RequestHandler = ({ request }) =>
  handle(async () => {
    await authorize(request, 'sync');
    const body = await request.json().catch(() => ({}));
    const sources = body?.sources ?? [];
    if (!Array.isArray(sources) || sources.some((s) => typeof s !== 'string') || sources.length > 100) {
      throw new ApiError(400, 'bad_request', 'sources must be a list of source names.');
    }
    return json({ sync: startSync(sources) }, { status: 202 });
  });
