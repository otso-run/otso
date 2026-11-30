import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle, intParam } from '$lib/server/v1/http';
import { DATE_PATTERN, fixedRange, readDay } from '$lib/server/day';

// Everything from one day, in the order it happened, with a count per source.
// The caller sends its own date and time zone offset, as for on-this-day.
// `latest=1` gives the last `limit` records of the day instead of the first, and
// `around=<unix seconds>` the `limit` records nearest that moment. `offset`
// pages through the rest of a busy day.
export const GET: RequestHandler = ({ request, url }) =>
  handle(async () => {
    await authorize(request, 'read');
    const date = url.searchParams.get('date') ?? '';
    if (!DATE_PATTERN.test(date)) throw new ApiError(400, 'bad_request', 'date must look like 2026-11-29.');
    const tzOffset = intParam(url, 'tzOffset', 0, -14 * 60, 14 * 60);
    const limit = intParam(url, 'limit', 200, 1, 2000);
    const range = fixedRange(date, tzOffset);
    if (!range) throw new ApiError(400, 'bad_request', 'There is no such day.');
    const latest = url.searchParams.get('latest') === '1';
    const around = url.searchParams.has('around') ? intParam(url, 'around', 0, range.start, range.end) : undefined;
    const offset = intParam(url, 'offset', 0, 0, 1_000_000);
    const day = await readDay(date, range, tzOffset, limit, 0, { latest, around, offset });
    return json({ ...day, tzOffset });
  });
