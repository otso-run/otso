import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { MONTH_PATTERN, fixedEdges, readMonth } from '$lib/server/day';

const HOUR = 3600;

// How much was recorded on each day of a month, for the day view's calendar.
// The browser sends the local midnights that bound the days, so each count is
// for the reader's own day whatever the clocks did that month.
export const GET: RequestHandler = async ({ url }) => {
  const month = url.searchParams.get('month') ?? '';
  if (!MONTH_PATTERN.test(month)) error(400, 'month must look like 2026-11.');
  const raw = Number.parseInt(url.searchParams.get('tzOffset') ?? '', 10);
  const tzOffset = Number.isFinite(raw) ? Math.min(840, Math.max(-840, raw)) : 0;

  let edges = fixedEdges(month, tzOffset);
  const sent = url.searchParams.get('edges');
  if (sent !== null) {
    const list = sent.split(',').map(Number);
    const days = edges.length - 1;
    const utcStart = fixedEdges(month, 0)[0];
    const ok =
      list.length === days + 1 &&
      list.every((n) => Number.isInteger(n)) &&
      Math.abs(list[0] - utcStart) <= 15 * HOUR &&
      list.every((n, i) => i === 0 || (n - list[i - 1] >= 22 * HOUR && n - list[i - 1] <= 26 * HOUR));
    if (!ok) error(400, 'edges must be the midnights that bound each day of the month, in epoch seconds.');
    edges = list;
  }
  return json({ month, days: await readMonth(edges) });
};
