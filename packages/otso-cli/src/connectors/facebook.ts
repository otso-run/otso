import type { Archive } from '../core/archive.js';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { fromUnixSeconds, iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, shortHash } from './util.js';

/**
 * Facebook's "Download your information" export, in JSON. Two sources read
 * the same zip, like Takeout and Gmail:
 *
 *   facebook            your posts (timeline and groups), comments and reactions
 *   facebook-messenger  Messenger threads: inbox, archived, requests, filtered,
 *                       and the end-to-end encrypted chats, which Messenger
 *                       exports separately (Settings > Privacy & safety >
 *                       End-to-end encrypted chats > Message storage > Download)
 *
 * Both the newer layout (your_facebook_activity/...) and the older one
 * (posts/, comments/, messages/ at the top) are understood. Facebook writes
 * text as UTF-8 bytes escaped as Latin-1 characters ("Ã©" for "é"); that's
 * undone on read.
 */

/** Undo Facebook's double-encoding when a string is made only of byte-range characters. */
export function fixText(s: unknown): string {
  if (typeof s !== 'string') return '';
  if (!/[\u0080-ÿ]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  try {
    const out = Buffer.from(s, 'latin1').toString('utf8');
    return out.includes('�') ? s : out;
  } catch {
    return s;
  }
}

const arr = (v: any, ...keys: string[]): any[] => {
  if (Array.isArray(v)) return v;
  for (const k of keys) if (Array.isArray(v?.[k])) return v[k];
  return [];
};

function attachments(p: any) {
  const links: string[] = [];
  const media: string[] = [];
  const places: string[] = [];
  for (const a of p.attachments ?? []) {
    for (const d of a.data ?? []) {
      if (d.external_context?.url) links.push(d.external_context.url);
      if (d.media) media.push(fixText(d.media.description || d.media.title || d.media.uri));
      if (d.place?.name) places.push(fixText(d.place.name));
      if (d.text) media.push(fixText(d.text));
    }
  }
  return { links, media: media.filter(Boolean), places };
}

export function postRows(items: any[], kind = 'Post') {
  return items
    .map((p) => {
      const text = fixText((p.data ?? []).map((d: any) => d.post).filter(Boolean).join('\n'));
      const { links, media, places } = attachments(p);
      const title = fixText(p.title);
      if (!text && !links.length && !media.length && !title) return null;
      return {
        source_id: `fb-post-${p.timestamp}-${shortHash(text, title, links[0])}`,
        type: 'CreateAction',
        source: 'facebook',
        additionalType: kind,
        name: title || text.split('\n')[0].slice(0, 120) || 'Post',
        text: [text, ...media].filter(Boolean).join('\n'),
        startTime: fromUnixSeconds(p.timestamp),
        object: { url: links[0] ?? null, links, places, tags: (p.tags ?? []).map((t: any) => fixText(t.name ?? t)) },
      };
    })
    .filter(Boolean);
}

export function commentRows(items: any[]) {
  return items
    .map((c) => {
      const d = (c.data ?? []).find((x: any) => x.comment)?.comment ?? {};
      const text = fixText(d.comment);
      if (!text) return null;
      return {
        source_id: `fb-comment-${c.timestamp}-${shortHash(text)}`,
        type: 'CommentAction',
        source: 'facebook',
        additionalType: 'Comment',
        name: fixText(c.title) || 'Comment',
        text,
        startTime: fromUnixSeconds(d.timestamp ?? c.timestamp),
        object: { group: fixText(d.group) || null },
      };
    })
    .filter(Boolean);
}

export function reactionRows(items: any[]) {
  return items
    .map((r) => {
      const reaction = (r.data ?? []).find((x: any) => x.reaction)?.reaction?.reaction ?? 'LIKE';
      const title = fixText(r.title);
      if (!title) return null;
      return {
        source_id: `fb-reaction-${r.timestamp}-${shortHash(title)}`,
        type: 'ReactAction',
        source: 'facebook',
        additionalType: 'Reaction',
        name: title,
        text: '',
        startTime: fromUnixSeconds(r.timestamp),
        object: { reaction: String(reaction).toLowerCase() },
      };
    })
    .filter(Boolean);
}

// ── Messenger ──────────────────────────────────────────────────────────────

export interface Thread {
  title: string;
  path: string;
  participants: string[];
  messages: { sender: string; text: string; at: number; media: string[]; link: string | null; reactions: string[] }[];
}

/** Classic message_N.json, or the E2EE export's camelCase thread file. */
export function parseThread(data: any, file: string): Thread | null {
  if (!Array.isArray(data?.messages)) return null;
  const e2ee = data.messages.some((m: any) => 'senderName' in m) || typeof data.participants?.[0] === 'string';
  const participants = (data.participants ?? []).map((p: any) => fixText(typeof p === 'string' ? p : p?.name)).filter(Boolean);
  const messages = data.messages
    .filter((m: any) => !(m.is_unsent || m.isUnsent))
    .map((m: any) =>
      e2ee
        ? {
            sender: fixText(m.senderName),
            text: fixText(m.text),
            at: Number(m.timestamp),
            media: (m.media ?? []).map((x: any) => fixText(x.uri ?? x)).filter(Boolean),
            link: null,
            reactions: (m.reactions ?? []).map((x: any) => fixText(x.reaction ?? x)),
          }
        : {
            sender: fixText(m.sender_name),
            text: fixText(m.content ?? m.share?.share_text ?? ''),
            at: Number(m.timestamp_ms),
            media: [...(m.photos ?? []), ...(m.videos ?? []), ...(m.files ?? []), ...(m.audio_files ?? []), ...(m.gifs ?? [])].map((x: any) => fixText(x.uri)).filter(Boolean),
            link: m.share?.link ?? null,
            reactions: (m.reactions ?? []).map((x: any) => fixText(x.reaction)),
          }
    )
    .filter((m: any) => Number.isFinite(m.at) && (m.text || m.media.length || m.link));
  const title = fixText(data.title ?? data.threadName) || participants.join(', ') || 'Messenger';
  return { title, path: data.thread_path ?? file.replace(/\/message_\d+\.json$/, ''), participants, messages };
}

export function messengerRows(t: Thread, me: string | null) {
  const others = t.participants.filter((p) => p !== me);
  // The chat is identified by who is in it: the main export and the E2EE one
  // name their folders differently but list the same people.
  const chat = [...new Set(t.participants)].sort().join('\u0000') || t.title;
  return t.messages.map((m) => ({
    // Keyed on the chat and the message itself, so the two exports line up.
    // Attachment-only messages have no text, so they also key on what they carry.
    source_id: `fbm-${shortHash(chat, m.at, m.sender, m.text || `${m.media.length}:${m.media.map((x) => x.split('/').pop()).join(',')}:${m.link ?? ''}`)}`,
    type: m.sender === me ? 'SendAction' : 'ReceiveAction',
    source: 'facebook-messenger',
    additionalType: 'Message',
    name: t.title,
    text: m.text,
    startTime: iso(m.at),
    agent: { name: m.sender },
    object: { thread: t.title, participants: others, media: m.media.length ? m.media : undefined, url: m.link ?? undefined, reactions: m.reactions.length ? m.reactions : undefined },
  }));
}

/** Your name: profile_information.json if present, else whoever is in the most threads. */
async function ownerName(archive: Archive, threads: Thread[]): Promise<string | null> {
  for (const f of archive.find(/profile_information\.json$/i)) {
    const p = await archive.readJson(f).catch(() => null);
    const name = fixText(p?.profile_v2?.name?.full_name ?? p?.profile?.name?.full_name);
    if (name) return name;
  }
  const count = new Map<string, number>();
  for (const t of threads) for (const p of new Set(t.participants)) count.set(p, (count.get(p) ?? 0) + 1);
  const top = [...count].sort((a, b) => b[1] - a[1])[0];
  return top && threads.length > 1 ? top[0] : null;
}

const MESSAGE_FILE = /(^|\/)messages\/(inbox|archived_threads|filtered_threads|message_requests|e2ee_cutover)\/[^/]+\/message_\d+\.json$/i;
// The E2EE download is a folder of one JSON per chat; read any JSON with a messages array outside the classic folders.
const E2EE_FILE = /\.json$/i;

export const facebookMessenger: Connector = {
  id: 'facebook-messenger',
  displayName: 'Facebook Messenger',
  description: 'Messenger chats, including end-to-end encrypted ones',
  kind: 'export',
  dbPath: 'facebook-messenger/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  exportGuide: {
    url: 'https://accountscenter.facebook.com/info_and_permissions/dyi',
    steps: [
      'In Accounts Center, choose "Download your information" > "Download or transfer information"',
      'Pick your Facebook profile, then "Specific types of information" > Messages',
      'Format: JSON, media quality: low (or skip media), date range: all time',
      'For end-to-end encrypted chats: in Messenger, Settings > Privacy & safety > End-to-end encrypted chats > Message storage > Download secure storage data',
      'Download the zip(s) when they are ready, then otso ingest facebook-messenger <each zip>',
    ],
    filePatterns: ['facebook-*.zip', 'messages*.zip'],
    wait: 'minutes to a few days',
  },
  async ingest({ store, log }, archive) {
    const classic = archive.find(MESSAGE_FILE);
    const candidates = classic.length ? classic : archive.find(E2EE_FILE).filter((f) => !/profile_information/i.test(f));
    const threads = new Map<string, Thread>();
    for (const file of candidates) {
      const t = parseThread(await archive.readJson(file).catch(() => null), file);
      if (!t || !t.messages.length) continue;
      const prev = threads.get(t.path);
      if (prev) prev.messages.push(...t.messages);
      else threads.set(t.path, t);
    }
    if (!threads.size) throw new Error('No Messenger threads found. Expected messages/inbox/<chat>/message_1.json or the encrypted-chats JSON files.');
    const me = await ownerName(archive, [...threads.values()]);
    const stats: RunStats = {};
    let n = 0;
    for (const t of threads.values()) {
      const rows = messengerRows(t, me);
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
      n += rows.length;
    }
    log(`${n.toLocaleString()} messages in ${threads.size.toLocaleString()} chats`);
    return stats;
  },
};

export const facebook: Connector = {
  id: 'facebook',
  displayName: 'Facebook',
  description: 'Posts, group posts, comments and reactions',
  kind: 'export',
  dbPath: 'facebook/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  exportGuide: {
    url: 'https://accountscenter.facebook.com/info_and_permissions/dyi',
    steps: [
      'In Accounts Center, choose "Download your information" > "Download or transfer information"',
      'Pick your Facebook profile and "All available information" (or Posts, Comments and reactions, Groups, Messages)',
      'Format: JSON, date range: all time, media quality: low',
      'Download every part when Facebook emails you, then otso ingest facebook <each zip> (and otso ingest facebook-messenger for chats)',
    ],
    filePatterns: ['facebook-*.zip'],
    wait: 'minutes to a few days',
  },
  async ingest({ store, log }, archive) {
    const stats: RunStats = {};
    let found = 0;
    const add = async (re: RegExp, label: string, rows: (data: any) => any[]) => {
      for (const file of archive.find(re)) {
        const r = rows(await archive.readJson(file).catch(() => null));
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, r));
        if (r.length) log(`${label}: ${r.length.toLocaleString()}`);
        found++;
      }
    };
    await add(/(^|\/)posts\/your_posts[^/]*\.json$/i, 'Posts', (d) => postRows(arr(d, 'status_updates_v2')));
    await add(/(^|\/)groups\/(your_posts_in_groups|your_group_posts)[^/]*\.json$/i, 'Group posts', (d) => postRows(arr(d, 'group_posts_v2') .length ? arr(d, 'group_posts_v2') : arr(d?.group_posts, 'activity_log_data'), 'Group post'));
    await add(/(^|\/)(comments_and_reactions|comments)\/comments[^/]*\.json$/i, 'Comments', (d) => commentRows(arr(d, 'comments_v2', 'comments')));
    await add(/(^|\/)(comments_and_reactions|likes_and_reactions)\/(likes_and_reactions|posts_and_comments)[^/]*\.json$/i, 'Reactions', (d) => reactionRows(arr(d, 'reactions_v2', 'reactions')));
    if (archive.find(MESSAGE_FILE).length) log('This export has Messenger chats too. They are their own source: otso ingest facebook-messenger <the same zip>');
    if (!found) throw new Error('No Facebook posts, comments or reactions found. Request the export in JSON, not HTML.');
    return stats;
  },
};
