// Dates as the result list and the record view show them. Everything is in
// the browser's own time zone.

const DAY = 86_400_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

const time = (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** Whole days from `ts` (epoch seconds) to today: 0 today, 1 yesterday, negative in the future. */
export function daysAgo(ts: number, now = new Date()): number {
  return Math.round((startOfDay(now) - startOfDay(new Date(ts * 1000))) / DAY);
}

/**
 * A short date for the edge of a row: the time today, the weekday and time
 * this past week, the day this year, and the full date before that.
 */
export function shortWhen(ts: number, now = new Date()): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  const ago = daysAgo(ts, now);
  if (ago === 0) return time(d);
  if (ago > 0 && ago < 7) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time(d)}`;
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** The full date and time, for a record's own view. */
export function fullWhen(ts: number): string {
  if (!ts) return '';
  return new Date(ts * 1000).toLocaleString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

/**
 * The heading a result sits under when the list is in date order: Today,
 * Yesterday, then the rest of this week, the rest of this month, and a month
 * at a time before that.
 */
export function groupLabel(ts: number, now = new Date()): string {
  if (!ts) return 'No date';
  const d = new Date(ts * 1000);
  const ago = daysAgo(ts, now);
  if (ago < 0) return 'Upcoming';
  if (ago === 0) return 'Today';
  if (ago === 1) return 'Yesterday';
  if (ago < 7) return 'Earlier this week';
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) {
    return `Earlier in ${d.toLocaleDateString('en-US', { month: 'long' })}`;
  }
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

/** "Aug 5" or "Aug 5, 2024", for a range of dates. */
export function dayOnly(ts: number, now = new Date()): string {
  const d = new Date(ts * 1000);
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  });
}

/** A count short enough for a chip: 940, 1.2k, 38k, 1.4M. */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mar 2024" from "2024-03" (or a longer date that starts that way). */
export function monthLabel(month: string): string {
  const [year, m] = month.split('-');
  return `${MONTHS[parseInt(m) - 1] ?? ''} ${year}`.trim();
}

/** "Mar 2024", "Mar to Nov 2024" or "Mar 2024 to Nov 2026" for a range of months. */
export function monthRangeLabel(start: string, end: string): string {
  const a = start.slice(0, 7);
  const b = end.slice(0, 7);
  if (a === b) return monthLabel(a);
  if (a.slice(0, 4) === b.slice(0, 4)) return `${MONTHS[parseInt(a.slice(5)) - 1]} to ${monthLabel(b)}`;
  return `${monthLabel(a)} to ${monthLabel(b)}`;
}
