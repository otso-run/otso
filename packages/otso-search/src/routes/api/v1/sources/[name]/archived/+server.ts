import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { isArchived, setArchived } from '$lib/server/archived';

// Archive or unarchive a source. Body: { "archived": true }
export const PUT: RequestHandler = ({ request, params }) =>
  handle(async () => {
    await authorize(request, 'archive');
    const name = params.name.trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,199}$/i.test(name)) throw new ApiError(400, 'bad_request', 'That is not a source name.');
    const body = await request.json().catch(() => null);
    if (typeof body?.archived !== 'boolean') throw new ApiError(400, 'bad_request', 'Expected { "archived": true } or false.');
    const list = await setArchived(name, body.archived);
    return json({ name, archived: isArchived(name, list) });
  });
