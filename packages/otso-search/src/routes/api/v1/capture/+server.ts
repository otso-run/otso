import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { mediaFromFile, parseCapture, saveCapture, type CaptureMedia } from '$lib/server/capture';

// Save a note, link, photo or voice note into the capture source.
// JSON { id?, text?, url?, title?, date? }, or multipart/form-data with those fields and a "file".
export const POST: RequestHandler = ({ request }) =>
  handle(async () => {
    const token = await authorize(request, 'capture');
    let body: Record<string, unknown> | null = null;
    let media: CaptureMedia | undefined;
    if ((request.headers.get('content-type') ?? '').startsWith('multipart/form-data')) {
      // A photo or voice note: the same fields as form fields, and the file as "file".
      const form = await request.formData().catch(() => null);
      if (!form) throw new ApiError(400, 'bad_request', 'The form could not be read.');
      body = {};
      for (const key of ['id', 'text', 'url', 'title', 'date']) {
        const value = form.get(key);
        if (typeof value === 'string') body[key] = value;
      }
      const file = form.get('file');
      if (file instanceof File) media = await mediaFromFile(file);
    } else {
      body = await request.json().catch(() => null);
    }
    const input = parseCapture(body, media);
    const { capture, created } = await saveCapture(input, token.name, media).catch((err) => {
      if (err instanceof ApiError) throw err;
      console.error('[api/v1/capture]', err);
      throw new ApiError(503, 'unavailable', 'The capture could not be saved. Is the sources folder reachable?');
    });
    return json({ capture }, { status: created ? 201 : 200 });
  });
