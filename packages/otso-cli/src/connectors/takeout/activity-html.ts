import { htmlToText } from '../util.js';

/**
 * My Activity and YouTube history as HTML, which is what Takeout sends unless
 * JSON is picked under "Multiple formats". Each entry becomes the same shape
 * as an item in MyActivity.json, so the JSON row builders read it unchanged:
 *
 *   { header, title, titleUrl, subtitles: [{ name, url }], details, time }
 *
 * An entry in the HTML looks like:
 *
 *   <div class="outer-cell ...">
 *     <p class="mdl-typography--title">YouTube<br></p>
 *     <div class="content-cell ... mdl-typography--body-1">
 *       Watched <a href="https://www.youtube.com/watch?v=…">Title</a><br>
 *       <a href="https://www.youtube.com/channel/…">Channel</a><br>
 *       Jan 5, 2024, 3:04:05 PM EST<br>
 *     </div>
 *     <div class="content-cell ... mdl-typography--caption">Products: …</div>
 *   </div>
 *
 * Times are in the export's local format with a zone abbreviation. US and
 * day-first orders are understood, with the common abbreviations; an
 * unknown abbreviation is read as UTC.
 */

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

/** Offsets in hours for the zone abbreviations Takeout writes. */
const ZONES: Record<string, number> = {
  UTC: 0, GMT: 0, Z: 0, WET: 0, BST: 1, IST: 1, WEST: 1, CET: 1, CEST: 2, EET: 2, EEST: 3, MSK: 3,
  EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7, AKST: -9, AKDT: -8, HST: -10,
  AST: -4, ADT: -3, NST: -3.5, NDT: -2.5, JST: 9, KST: 9, AEST: 10, AEDT: 11, ACST: 9.5, ACDT: 10.5, AWST: 8, NZST: 12, NZDT: 13,
};

/** "Jan 5, 2024, 3:04:05 PM EST" / "5 Jan 2024, 15:04:05 CET" / "GMT+02:00" -> ISO UTC, or null. */
export function parseTakeoutTime(raw: string): string | null {
  const s = raw.replace(/[   ]/g, ' ').replace(/\s+/g, ' ').trim();
  const m =
    s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.?[Mm]\.?)? ?(.*)$/) ??
    s.match(/^(\d{1,2}) ([A-Za-z]{3,9})\.? (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AaPp]\.?[Mm]\.?)? ?(.*)$/);
  if (!m) return null;
  const dayFirst = /^\d/.test(m[1]);
  const monthName = (dayFirst ? m[2] : m[1]).toLowerCase();
  const month = MONTHS[monthName.slice(0, 4)] ?? MONTHS[monthName.slice(0, 3)];
  if (month === undefined) return null;
  const day = Number(dayFirst ? m[1] : m[2]);
  let hour = Number(m[4]);
  const ampm = m[7]?.replace(/\./g, '').toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  const zone = (m[8] ?? '').trim();
  let offset = ZONES[zone.toUpperCase()];
  const gmt = zone.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/i);
  if (gmt) offset = (gmt[1] === '-' ? -1 : 1) * (Number(gmt[2]) + Number(gmt[3] ?? 0) / 60);
  const utc = Date.UTC(Number(m[3]), month, day, hour, Number(m[5]), Number(m[6] ?? 0)) - (offset ?? 0) * 3600_000;
  return new Date(utc).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const href = (html: string) => html.match(/<a\b[^>]*href="([^"]+)"/i)?.[1]?.replace(/&amp;/g, '&') ?? null;

export interface HtmlActivity {
  header: string;
  title: string;
  titleUrl?: string;
  subtitles: { name: string; url?: string }[];
  details: { name: string }[];
  time: string;
}

export function parseActivityHtml(html: string): HtmlActivity[] {
  const out: HtmlActivity[] = [];
  for (const cell of html.split(/<div class="outer-cell\b/i).slice(1)) {
    const header = htmlToText(cell.match(/<p class="mdl-typography--title">([\s\S]*?)<\/p>/i)?.[1] ?? '');
    // The first body cell that isn't the right-aligned (usually empty) one.
    const body = cell.match(/<div class="content-cell[^"]*mdl-typography--body-1(?![^"]*text-right)[^"]*">([\s\S]*?)<\/div>/i)?.[1];
    if (!body) continue;
    const lines = body.split(/<br\s*\/?>/i).map((l) => l.trim()).filter((l) => htmlToText(l));
    let time: string | null = null;
    let timeAt = -1;
    for (let i = lines.length - 1; i >= 0 && !time; i--) {
      time = parseTakeoutTime(htmlToText(lines[i]));
      if (time) timeAt = i;
    }
    if (!time || !lines.length) continue;
    const titleUrl = href(lines[0]) ?? undefined;
    const title = htmlToText(lines[0]).replace(/\s+/g, ' ');
    const subtitles = [];
    for (const l of lines.slice(1, timeAt)) subtitles.push({ name: htmlToText(l).replace(/\s+/g, ' '), url: href(l) ?? undefined });
    const caption = cell.match(/<div class="content-cell[^"]*mdl-typography--caption[^"]*">([\s\S]*?)<\/div>/i)?.[1] ?? '';
    const details = caption
      .split(/<b>/i)
      .filter((b) => /^Details:/i.test(htmlToText(b)))
      .flatMap((b) => b.split(/<br\s*\/?>/i).slice(1).map((d) => ({ name: htmlToText(d) })))
      .filter((d) => d.name);
    out.push({ header: header || 'Google', title, titleUrl, subtitles, details, time });
  }
  return out;
}
