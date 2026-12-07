import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DATE_PATTERN, edgesRange, fixedRange, readDay, type DayRange } from '$lib/server/day';

const clamp = (value: string | null, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// Everything from one day, for the home page and the day view. The browser
// sends the day's own edges (its local midnights, as epoch seconds), so a day
// is the reader's day even when the clocks change and it is 23 or 25 hours.
export const GET: RequestHandler = async ({ url }) => {
  const date = url.searchParams.get('date') ?? '';
  if (!DATE_PATTERN.test(date)) error(400, 'date must look like 2026-11-29.');
  const tzOffset = clamp(url.searchParams.get('tzOffset'), 0, -14 * 60, 14 * 60);

  let range: DayRange | null = fixedRange(date, tzOffset);
  if (!range) error(400, 'There is no such day.');
  if (url.searchParams.has('start') || url.searchParams.has('end')) {
    range = edgesRange(date, url.searchParams.get('start'), url.searchParams.get('end'));
    if (!range) error(400, 'start and end must be the two ends of that day, in epoch seconds.');
  }

  const limit = clamp(url.searchParams.get('limit'), 500, 1, 2000);
  const years = clamp(url.searchParams.get('years'), 0, 0, 20);
  return json(await readDay(date, range, tzOffset, limit, years));
};
