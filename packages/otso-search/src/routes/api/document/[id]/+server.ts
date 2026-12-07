import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSearchBackend } from '$lib/search';
import { isPhotoSource } from '$lib/photos';
import { photoTwin } from '$lib/server/photos/twin';

export const GET: RequestHandler = async ({ params }) => {
  const id = parseInt(params.id);
  if (isNaN(id)) {
    throw error(400, 'Invalid document ID');
  }

  const backend = await getSearchBackend();
  const doc = await backend.getDocument(id);

  if (!doc) {
    throw error(404, 'Document not found');
  }

  if (isPhotoSource(doc.source)) {
    doc.photo_twin = await photoTwin(doc.source, doc.title ?? '', doc.ts).catch(() => null);
  }

  return json(doc);
};
