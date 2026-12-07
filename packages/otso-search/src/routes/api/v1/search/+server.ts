import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getSearchBackend } from '$lib/search';
import { ApiError, authorize, handle, intParam, listParam, monthParam } from '$lib/server/v1/http';
import { toEntry } from '$lib/server/v1/entries';
import type { SortOrder } from '$lib/search/types';

// Full-text search, or newest first when q is empty and a filter is given.
export const GET: RequestHandler = ({ request, url }) =>
  handle(async () => {
    await authorize(request, 'read');
    const q = (url.searchParams.get('q') ?? '').trim();
    if (q.length > 500) throw new ApiError(400, 'bad_request', 'q is too long.');
    const limit = intParam(url, 'limit', 50, 1, 200);
    const offset = intParam(url, 'offset', 0, 0, 100_000);
    const sources = listParam(url, 'sources');
    const from = monthParam(url, 'from');
    const to = monthParam(url, 'to');
    const dateRange = from || to ? { start: from ?? '1970-01', end: to ?? '2999-12' } : undefined;

    const sortRaw = url.searchParams.get('sort');
    if (sortRaw && !['relevance', 'newest', 'oldest'].includes(sortRaw)) {
      throw new ApiError(400, 'bad_request', 'sort must be relevance, newest or oldest.');
    }
    const sort = (sortRaw || undefined) as SortOrder | undefined;

    const backend = await getSearchBackend();
    const { results, facets, total } = await backend.search(q, limit, sources, offset, dateRange, sort);
    const count = total ?? results.length;
    const next = offset + results.length < count ? offset + results.length : null;
    return json({ query: q, results: results.map(toEntry), facets, total: count, nextOffset: next });
  });
