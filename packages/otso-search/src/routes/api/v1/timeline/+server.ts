import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSearchBackend } from '$lib/search';
import { ApiError, authorize, handle, listParam } from '$lib/server/v1/http';

// Entry counts per month and source, optionally for a query.
export const GET: RequestHandler = ({ request, url }) =>
  handle(async () => {
    await authorize(request, 'read');
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q.length > 500) throw new ApiError(400, 'bad_request', 'q is too long.');
    const t = await (await getSearchBackend()).getTimeline(q || undefined, listParam(url, 'sources'));
    return json({
      months: t.buckets.filter((b) => b.month),
      first: t.minMonth || null,
      last: t.maxMonth || null,
      totals: t.sourceTotals
    });
  });
