import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { authorize, handle } from '$lib/server/v1/http';
import { sourceStatuses } from '$lib/server/v1/sources';

// Every source in the index: size, date range, archived, and last sync.
export const GET: RequestHandler = ({ request }) =>
  handle(async () => {
    await authorize(request, 'read');
    return json({ sources: await sourceStatuses() });
  });
