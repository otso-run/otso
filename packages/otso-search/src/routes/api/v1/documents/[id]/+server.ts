import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSearchBackend } from '$lib/search';
import { ApiError, authorize, handle, isoDate } from '$lib/server/v1/http';

// One entry in full.
export const GET: RequestHandler = ({ request, params }) =>
  handle(async () => {
    await authorize(request, 'read');
    const id = Number(params.id);
    if (!Number.isInteger(id) || id < 0) throw new ApiError(400, 'bad_request', 'id must be a whole number.');
    const doc = await (await getSearchBackend()).getDocument(id);
    if (!doc) throw new ApiError(404, 'not_found', 'No entry has this id. The index may have been rebuilt since.');
    return json({
      id: doc.id,
      source: doc.source,
      type: doc.entry_type,
      title: doc.title ?? '',
      content: doc.content ?? '',
      date: isoDate(doc.ts),
      url: doc.url || null,
      metadata: doc.metadata ?? {}
    });
  });
