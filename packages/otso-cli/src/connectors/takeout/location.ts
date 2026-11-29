import type { TableDef } from '../../core/chronicle.js';
import { iso } from '../../core/time.js';

/**
 * Raw Location History points, the part of Timeline that google_places
 * (visits) doesn't cover:
 *   Records.json     Takeout "Location History (Timeline)": { locations: [...] }
 *                    with latitudeE7/longitudeE7 and timestamp or timestampMs
 *   Timeline.json    the on-device export from Google Maps (2024+):
 *                    rawSignals[].position and semanticSegments[].timelinePath
 *
 * Phones log a point every few seconds, so points are thinned to one every
 * two minutes unless you moved more than 200 m, which keeps a route's shape
 * at a fraction of the size. Each point is keyed on its time, so the two
 * exports and repeated imports line up.
 */

export const LOCATION_TABLE: TableDef = {
  name: 'google_location',
  key: 'source_id',
  columns: ['source_id', 'lat', 'lng', 'accuracy', 'source', 'activity', 'startTime'],
};

const MIN_GAP_MS = 120_000;
const MIN_MOVE_M = 200;

export interface Point {
  at: number;
  lat: number;
  lng: number;
  accuracy: number | null;
  source: string | null;
  activity: string | null;
}

function metres(a: Point, b: Point) {
  const r = 6371e3;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.sqrt(h));
}

const latLng = (s?: string): [number, number] | null => {
  const m = s?.replace(/°/g, '').match(/(-?[\d.]+),\s*(-?[\d.]+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/** Every point in a Records.json or Timeline.json, unthinned. */
export function locationPoints(data: any): Point[] {
  const out: Point[] = [];
  for (const l of data?.locations ?? []) {
    const at = l.timestamp ? Date.parse(l.timestamp) : Number(l.timestampMs);
    if (!Number.isFinite(at) || typeof l.latitudeE7 !== 'number') continue;
    const act = l.activity?.[0]?.activity?.[0]?.type ?? null;
    out.push({ at, lat: l.latitudeE7 / 1e7, lng: l.longitudeE7 / 1e7, accuracy: l.accuracy ?? null, source: l.source ?? null, activity: act });
  }
  for (const s of data?.rawSignals ?? []) {
    const p = s?.position;
    const ll = latLng(p?.LatLng ?? p?.latLng);
    const at = Date.parse(p?.timestamp);
    if (ll && Number.isFinite(at)) out.push({ at, lat: ll[0], lng: ll[1], accuracy: p.accuracyMeters ?? null, source: p.source ?? null, activity: null });
  }
  for (const seg of data?.semanticSegments ?? []) {
    for (const t of seg?.timelinePath ?? []) {
      const ll = latLng(t?.point);
      const at = Date.parse(t?.time);
      if (ll && Number.isFinite(at)) out.push({ at, lat: ll[0], lng: ll[1], accuracy: null, source: 'timeline', activity: null });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** One point per MIN_GAP_MS unless you moved more than MIN_MOVE_M. */
export function thin(points: Point[]): Point[] {
  const out: Point[] = [];
  let last: Point | null = null;
  for (const p of points) {
    if (last && p.at - last.at < MIN_GAP_MS && metres(last, p) < MIN_MOVE_M) continue;
    if (last && p.at === last.at) continue;
    out.push(p);
    last = p;
  }
  return out;
}

export function locationRows(data: any) {
  return thin(locationPoints(data)).map((p) => ({
    source_id: `loc-${p.at}`,
    lat: Math.round(p.lat * 1e6) / 1e6,
    lng: Math.round(p.lng * 1e6) / 1e6,
    accuracy: p.accuracy,
    source: p.source,
    activity: p.activity,
    startTime: iso(p.at),
  }));
}
