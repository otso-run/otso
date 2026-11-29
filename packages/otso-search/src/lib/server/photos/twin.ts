import { query } from '$lib/search/pool';
import { PHOTO_SOURCES, type PhotoSource } from '$lib/photos';

/** The same photo in the other library. */
export interface PhotoTwin {
  source: PhotoSource;
  external_id: string;
  url: string | null;
}

/**
 * Finds the copy of a photo in the other photo source: the same file name
 * taken at the same second. A photo backed up from the iPhone to both Apple
 * Photos and Google Photos is two records, and only the Google one has a
 * link to open it.
 */
export async function photoTwin(source: PhotoSource, title: string, ts: number): Promise<PhotoTwin | null> {
  if (!title.trim() || !ts) return null;
  const other = PHOTO_SOURCES.find((s) => s !== source)!;
  const phrase = `title:"${title.replace(/"/g, '""')}"`;
  const row = await query<{ external_id: string; url: string | null } | undefined>(
    `SELECT search_entries.external_id, search_entries.url
     FROM search_entries CROSS JOIN search_entry_map m ON m.rowid = search_entries.rowid
     WHERE search_entries MATCH ? AND m.source = ? AND m.ts BETWEEN ? AND ? AND search_entries.title = ?
     ORDER BY abs(m.ts - ?) LIMIT 1`,
    [phrase, other, ts - 2, ts + 2, title, ts],
    'get'
  );
  return row?.external_id ? { source: other, external_id: row.external_id, url: row.url || null } : null;
}
