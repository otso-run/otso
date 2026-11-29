import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { MONTH_PATTERN, readMonth } from '$lib/server/day';

// How much was recorded on each day of a month, for the day view's calendar.
export const GET: RequestHandler = async ({ url }) => {
  const month = url.searchParams.get('month') ?? '';
  if (!MONTH_PATTERN.test(month)) error(400, 'month must look like 2026-11.');
  const raw = Number.parseInt(url.searchParams.get('tzOffset') ?? '', 10);
  const tzOffset = Number.isFinite(raw) ? Math.min(840, Math.max(-840, raw)) : 0;
  return json({ month, days: await readMonth(month, tzOffset) });
};
