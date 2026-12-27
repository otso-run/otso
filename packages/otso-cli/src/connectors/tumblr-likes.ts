import { EVENTS_TABLE, type ChronicleStore } from '../core/chronicle.js';
import { saveCredentials, type Credentials } from '../core/credentials.js';
import { getJson, HttpError } from '../core/http.js';
import { RELAY_REDIRECT_URI, waitForAuthorizationCode } from '../core/oauth.js';
import { fromUnixSeconds } from '../core/time.js';
import { fetchImages, type WantedImage } from './images.js';
import type { AuthSpec, RunContext, RunStats } from './types.js';
import { addStats, shortHash } from './util.js';

/**
 * The posts you liked on Tumblr, through the official v2 API. (Your own posts
 * come from the blog export; see tumblr.ts.)
 *
 * Signing in uses OAuth 2 with your own registered app. Access tokens last
 * under an hour and each refresh hands out a new refresh token, so every sync
 * saves the new one straight away.
 *
 * Likes come newest first, 20 at a time, and an app gets 1,000 requests an
 * hour and 5,000 a day. The stretches of time still to be read are saved
 * after every page, so a first sync that runs into the limit keeps what it
 * has and the next one carries on from there.
 *
 * The images in them are downloaded to <source>/images/ (images.ts).
 *
 * Likes are only ever added: Tumblr doesn't say whether a like disappeared
 * because you took it back or because the post or its blog was deleted.
 *
 * Tumblr's own total can be far higher than what it returns: on an old account,
 * every page before a certain date can come back empty, whatever is asked for.
 * So each sync compares the two and says so.
 */

const API = 'https://api.tumblr.com/v2';
const AUTHORIZE = 'https://www.tumblr.com/oauth2/authorize';
const PAGE = 20;
const NEWEST = 'likes_newest';
const GAPS = 'likes_gaps';

/** Likes still to read: older than `before`, back to `until` (null: no bound). Unix seconds. */
interface Gap {
  before: number | null;
  until: number | null;
}

/** The searchable text of one Neue Post Format block. */
function blockText(b: any): string {
  const parts =
    b?.type === 'text'
      ? [b.text]
      : b?.type === 'image'
        ? [b.alt_text, b.caption]
        : b?.type === 'link'
          ? [b.title, b.description, b.url]
          : b?.type === 'audio'
            ? [b.title, b.artist, b.album]
            : b?.type === 'video'
              ? [b.alt_text, b.caption, b.url]
              : b?.type === 'poll'
                ? [b.question, ...(b.answers ?? []).map((a: any) => a?.answer_text)]
                : [];
  return parts.filter((p) => typeof p === 'string' && p.trim()).join('\n');
}

function blockMedia(b: any): string[] {
  // Every size of a picture is listed, largest first.
  if (b?.type === 'image') return [b.media?.[0]?.url];
  if (b?.type === 'video' || b?.type === 'audio') return [b.media?.url ?? b.url];
  return [];
}

export function likeRow(post: any) {
  // A reblog's trail holds the original post and what others added to it;
  // `content` is only what the last blog added.
  const trail: any[] = post.trail ?? [];
  const blocks: any[] = [...trail.flatMap((t) => t?.content ?? []), ...(post.content ?? [])];
  const text = blocks.map(blockText).filter(Boolean).join('\n');
  const blog: string | null = post.blog_name ?? post.blog?.name ?? null;
  const author: string | null = trail[0]?.blog?.name ?? trail[0]?.broken_blog?.name ?? trail[0]?.broken_blog_name ?? blog;
  const kind: string = blocks.find((b) => b?.type && b.type !== 'text')?.type ?? 'text';
  const firstLine = text.split('\n').find((l) => l.trim())?.trim();
  return {
    source_id: `like-${post.id_string ?? post.id}`,
    type: 'LikeAction',
    source: 'tumblr',
    object: {
      name: (firstLine || post.summary || `${kind[0].toUpperCase()}${kind.slice(1)} post by ${author ?? 'a deleted blog'}`).slice(0, 120),
      text,
      url: post.post_url ?? null,
      kind,
      author,
      // The blog you liked it on, when that's a reblog of someone else's post.
      via: blog !== author ? blog : undefined,
      tags: post.tags ?? [],
      media: [...new Set(blocks.flatMap(blockMedia).filter(Boolean))],
      link: post.source_url || undefined,
      posted: fromUnixSeconds(post.timestamp),
    },
    end_time: fromUnixSeconds(post.liked_timestamp),
  };
}

async function token(creds: Credentials, body: Record<string, string>) {
  return getJson<any>(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...body, client_id: creds.clientId, client_secret: creds.clientSecret }).toString(),
    retries: 2,
  });
}

/** A fresh access token; saves the new refresh token before anything else can fail. */
async function accessToken(creds: Credentials): Promise<string> {
  if (!creds.refreshToken) throw new Error('Not signed in to Tumblr. Run: otso auth tumblr');
  let t: any;
  try {
    t = await token(creds, { grant_type: 'refresh_token', refresh_token: creds.refreshToken });
  } catch (err) {
    if (err instanceof HttpError && (err.status === 400 || err.status === 401)) {
      throw new Error('Tumblr did not accept the saved sign-in (it may have expired or been revoked). Run: otso auth tumblr');
    }
    throw err;
  }
  if (!t?.access_token) throw new Error('Tumblr did not return an access token. Run: otso auth tumblr');
  if (t.refresh_token && t.refresh_token !== creds.refreshToken) {
    creds.refreshToken = t.refresh_token;
    await saveCredentials('tumblr', { ...creds });
  }
  return t.access_token;
}

export const tumblrAuth: AuthSpec = {
  setupUrl: 'https://www.tumblr.com/oauth/apps',
  instructions: [
    'Signing in is for the posts you liked; your own posts come from the blog export (otso ingest tumblr).',
    'Register an application at tumblr.com/oauth/apps (any name and website).',
    `Set both the default callback URL and the OAuth2 redirect URL to ${RELAY_REDIRECT_URI} (it passes the sign-in back to this Mac).`,
    'Enter its OAuth consumer key and secret; your browser then opens so you can allow access.',
  ],
  fields: [
    { name: 'clientId', label: 'OAuth consumer key' },
    { name: 'clientSecret', label: 'OAuth consumer secret', secret: true },
  ],
  async verify(creds) {
    let bearer: string;
    if (creds.refreshToken) {
      bearer = await accessToken(creds);
    } else {
      const authorize = new URL(AUTHORIZE);
      authorize.search = new URLSearchParams({
        client_id: creds.clientId,
        response_type: 'code',
        redirect_uri: RELAY_REDIRECT_URI,
        // Read only, plus a refresh token.
        scope: 'basic offline_access',
      }).toString();
      const code = await waitForAuthorizationCode({ authorizeUrl: authorize.toString(), log: console.log });
      const t = await token(creds, { grant_type: 'authorization_code', code, redirect_uri: RELAY_REDIRECT_URI });
      if (!t?.access_token || !t.refresh_token) throw new Error('Tumblr did not return a refresh token');
      creds.refreshToken = t.refresh_token;
      bearer = t.access_token;
    }
    const me = await getJson<any>(`${API}/user/info`, { headers: { Authorization: `Bearer ${bearer}` } });
    if (!me?.response?.user) throw new Error('Tumblr did not accept the sign-in');
    return me.response.user.name || 'Tumblr';
  },
};

function savedGaps(raw: string | null): Gap[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * The images of every stored like. Tumblr's own video and audio files are
 * left as links, and so is anything hosted elsewhere.
 */
function likedImages(store: ChronicleStore): WantedImage[] {
  const media = store.db
    .query("SELECT source_id, m.value AS url FROM events, json_each(json_extract(object, '$.media')) m WHERE events.type = 'LikeAction'")
    .all() as { source_id: string; url: string }[];
  return media
    .filter(({ url }) => {
      const u = URL.canParse(url) ? new URL(url) : null;
      return !!u && u.hostname.endsWith('.media.tumblr.com') && !/\.(mp4|mov|webm|mp3|m4a|aac)$/i.test(u.pathname);
    })
    .map(({ source_id, url }) => ({ id: `${source_id}-${shortHash(url)}`, url }));
}

export async function syncLikes({ store, credentials, full, log, sourceDir }: RunContext): Promise<RunStats> {
  let bearer = await accessToken(credentials);
  const fetchPage = async (before: number | null) => {
    const p = new URLSearchParams({ limit: String(PAGE), npf: 'true' });
    if (before !== null) p.set('before', String(before));
    const get = () => getJson<any>(`${API}/user/likes?${p}`, { headers: { Authorization: `Bearer ${bearer}` }, retryRateLimit: false });
    try {
      return (await get())?.response;
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 401) throw err;
      // A long first sync can outlive the access token.
      bearer = await accessToken(credentials);
      return (await get())?.response;
    }
  };

  const stats: RunStats = {};
  let newest = full ? null : Number(store.getState(NEWEST)) || null;
  // What was liked since the last sync, then anything an earlier sync didn't get to.
  const gaps: Gap[] = [{ before: null, until: newest }, ...(full ? [] : savedGaps(store.getState(GAPS)))];
  let pages = 0;
  let read = 0;
  let total = 0;
  let limited = false;

  walk: while (gaps.length) {
    const { until } = gaps[0];
    for (let before = gaps[0].before; ; ) {
      let res: any;
      try {
        res = await fetchPage(before);
      } catch (err) {
        if (!(err instanceof HttpError) || err.status !== 429) throw err;
        if (!pages) throw new Error("Tumblr's request limit is used up (1,000 an hour, 5,000 a day). Try again in an hour or so");
        limited = true;
        break walk;
      }
      const posts: any[] = res?.liked_posts ?? [];
      read += posts.length;
      total = Number(res?.liked_count) || total;
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, posts.filter((p) => p?.id_string ?? p?.id).map(likeRow)));

      const times = posts.map((p) => Number(p?.liked_timestamp)).filter((t) => t > 0);
      const oldest = times.length ? Math.min(...times) : null;
      if (times.length) newest = Math.max(newest ?? 0, ...times);

      // Ask again for the oldest second, in case a page ended between two
      // likes made in it; once that brings nothing older, step past it. A
      // page Tumblr has emptied (deleted posts) still links to the next one.
      const linked = Number(res?._links?.next?.query_params?.before) || null;
      const candidates = oldest !== null ? [oldest + 1, oldest] : [linked];
      const next = candidates.find((c) => c !== null && (before === null || c < before)) ?? null;
      const done = next === null || (until !== null && (oldest ?? next) < until);

      if (done) gaps.shift();
      else gaps[0] = { before: next, until };
      if (newest) store.setState(NEWEST, String(newest));
      store.setState(GAPS, JSON.stringify(gaps));
      if (++pages % 50 === 0) log(`${read.toLocaleString()} likes read so far`);
      if (done) break;
      before = next;
    }
  }

  log(`${(stats.events?.inserted ?? 0).toLocaleString()} new likes`);
  if (limited) log("Reached Tumblr's request limit (1,000 an hour, 5,000 a day); the next sync carries on with the older likes");
  else {
    const { n } = store.db.query("SELECT count(*) AS n FROM events WHERE type = 'LikeAction'").get() as { n: number };
    if (n < total) {
      log(
        `Tumblr counts ${total.toLocaleString()} likes, but Otso has ${n.toLocaleString()}: Tumblr didn't return the other ${(total - n).toLocaleString()}. ` +
          "It doesn't say why; their posts may be deleted or hidden",
      );
    }
  }
  await fetchImages({ store, sourceDir, full, log }, likedImages(store), stats);
  return stats;
}
