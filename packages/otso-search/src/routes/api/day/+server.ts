import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DATE_PATTERN, readDay } from '$lib/server/day';

const clamp = (value: string | null, fallback: number, min: number, max: number) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// Everything from one day, for the home page and the day view. The browser
// sends its own time zone offset, so a day is the reader's day.
export const GET: RequestHandler = async ({ url }) => {
  const date = url.searchParams.get('date') ?? '';
  if (!DATE_PATTERN.test(date)) error(400, 'date must look like 2026-11-29.');
  const tzOffset = clamp(url.searchParams.get('tzOffset'), 0, -14 * 60, 14 * 60);
  const limit = clamp(url.searchParams.get('limit'), 500, 1, 2000);
  const years = clamp(url.searchParams.get('years'), 0, 0, 20);
  const day = await readDay(date, tzOffset, limit, years);
  if (!day) error(400, 'There is no such day.');
  return json(day);
};
