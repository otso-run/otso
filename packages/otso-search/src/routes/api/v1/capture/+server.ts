import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { parseCapture, saveCapture } from '$lib/server/capture';

// Save a note or link into the capture source. Body: { id?, text?, url?, title?, date? }
export const POST: RequestHandler = ({ request }) =>
  handle(async () => {
    const token = await authorize(request, 'capture');
    const body = await request.json().catch(() => null);
    const input = parseCapture(body);
    const { capture, created } = await saveCapture(input, token.name).catch((err) => {
      console.error('[api/v1/capture]', err);
      throw new ApiError(503, 'unavailable', 'The capture could not be saved. Is the sources folder reachable?');
    });
    return json({ capture }, { status: created ? 201 : 200 });
  });
