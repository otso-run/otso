import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSearchBackend } from '$lib/search';
import { ApiError, authorize, handle, isoDate } from '$lib/server/v1/http';
import { imagePath } from '$lib/server/v1/entries';
import { isPhotoSource } from '$lib/photos';
import { photoTwin } from '$lib/server/photos/twin';

// One entry in full.
export const GET: RequestHandler = ({ request, params }) =>
  handle(async () => {
    await authorize(request, 'read');
    const id = Number(params.id);
    if (!Number.isInteger(id) || id < 0) throw new ApiError(400, 'bad_request', 'id must be a whole number.');
    const doc = await (await getSearchBackend()).getDocument(id);
    if (!doc) throw new ApiError(404, 'not_found', 'No entry has this id. The index may have been rebuilt since.');
    const twin = isPhotoSource(doc.source) ? await photoTwin(doc.source, doc.title ?? '', doc.ts).catch(() => null) : null;
    return json({
      id: doc.id,
      source: doc.source,
      type: doc.entry_type,
      title: doc.title ?? '',
      content: doc.content ?? '',
      date: isoDate(doc.ts),
      url: doc.url || null,
      image: imagePath(doc.source, doc.external_id),
      alsoIn: twin ? { source: twin.source, url: twin.url, image: imagePath(twin.source, twin.external_id) } : null,
      metadata: doc.metadata ?? {}
    });
  });
