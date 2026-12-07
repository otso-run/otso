/**
 * Photos in the browser: which sources have pictures, and where to get one.
 * The server side is $lib/server/photos.
 */

export const PHOTO_SOURCES = ['apple-photos', 'googlephotos'] as const;
export type PhotoSource = (typeof PHOTO_SOURCES)[number];
export const isPhotoSource = (s: string | null | undefined): s is PhotoSource =>
  !!s && (PHOTO_SOURCES as readonly string[]).includes(s);

/** Longest edge in pixels. thumb fills a result row on a 2x screen; large fills the preview. */
export const SIZES = { thumb: 360, large: 1600 } as const;
export type PhotoSize = keyof typeof SIZES;

/** The picture for a record, or null when its source has none. */
export function photoSrc(
  record: { source?: unknown; external_id?: unknown },
  size: PhotoSize = 'thumb'
): string | null {
  const source = typeof record.source === 'string' ? record.source : '';
  const id = typeof record.external_id === 'string' ? record.external_id : '';
  if (!isPhotoSource(source) || !id) return null;
  return `/api/photo/${source}/${encodeURIComponent(id)}?size=${size}`;
}
