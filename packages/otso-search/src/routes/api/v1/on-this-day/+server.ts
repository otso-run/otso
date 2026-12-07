import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle, intParam } from '$lib/server/v1/http';
import { onThisDay } from '$lib/server/v1/entries';

// Entries from the same day in earlier years. The app sends its own date and
// time zone offset, so "today" is the phone's today.
export const GET: RequestHandler = ({ request, url }) =>
  handle(async () => {
    await authorize(request, 'read');
    const date = url.searchParams.get('date') ?? new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(date)) {
      throw new ApiError(400, 'bad_request', 'date must look like 2026-11-29.');
    }
    const tzOffset = intParam(url, 'tzOffset', 0, -14 * 60, 14 * 60);
    const limit = intParam(url, 'limit', 20, 1, 100);
    return json({ date, tzOffset, years: await onThisDay(date, tzOffset, limit) });
  });
