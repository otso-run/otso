import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { parse } from 'smol-toml';
import { statusRow } from '../src/connectors/mastodon.js';
import { ARENA_BLOCKS, ARENA_CHANNELS } from '../src/connectors/arena.js';
import { tomlBlock } from '../src/connectors/twitter.js';
import { ChronicleStore, EVENTS_TABLE, type Row, type TableDef } from '../src/core/chronicle.js';
import { REPO_TOML } from './helpers.js';

/**
 * The labels the queries give each row. A query with no `visibility` column
 * (or a NULL one) leaves the row private; see row_to_event in otso-indexer.
 */
function labels(source: string, tables: [TableDef, Row[]][], toml = readFileSync(REPO_TOML, 'utf8')) {
  const src = (parse(toml) as any).sources.find((s: any) => s.name === source);
  const store = ChronicleStore.open(':memory:');
  for (const [def, rows] of tables) {
    store.ensureTable(def);
    store.upsert(def, rows);
  }
  const db: Database = store.db;
  const out: Record<string, string> = {};
  for (const q of src.queries) {
    if (!db.query('SELECT 1 FROM sqlite_master WHERE name = ?').get(q.table)) continue;
    for (const r of db.query(q.sql).all() as any[]) out[r.external_id] = r.visibility ?? src.visibility ?? 'private';
  }
  store.close();
  return out;
}

const event = (source_id: string, type: string, object: object, extra: Row = {}): Row => ({
  source_id, type, object, startTime: '2024-01-01T00:00:00Z', end_time: '2024-01-01T00:00:00Z', ...extra,
});

describe('visibility labels', () => {
  test('sources with no public side have no public label', () => {
    const personal = ['gmail', 'fastmail', 'imessage', 'safari', 'google-search', 'apple-notes', 'apple-photos', 'google-location', 'readwise', 'claude', 'facebook', 'git'];
    for (const s of (parse(readFileSync(REPO_TOML, 'utf8')) as any).sources) {
      expect(s.visibility ?? 'private').toBe('private');
      if (!personal.includes(s.name) || s.name === 'claude') continue;
      for (const q of s.queries) expect(q.sql).not.toContain('visibility');
    }
  });

  test('pinboard: shared bookmarks only', () => {
    expect(labels('pinboard', [[EVENTS_TABLE, [
      event('a', 'BookmarkAction', { shared: true }), event('b', 'BookmarkAction', { shared: false }), event('c', 'BookmarkAction', {}),
    ]]])).toEqual({ a: 'public', b: 'private', c: 'private' });
  });

  test('github: public repositories, stars and events; unmarked events only in a public repository of yours', () => {
    const repo = (id: string, name: string, open: boolean) => event(id, 'CreateAction', { name, public: open }, { additionalType: 'Repository' });
    expect(labels('github', [[EVENTS_TABLE, [
      repo('open', 'me/open', true), repo('closed', 'me/closed', false),
      event('star', 'LikeAction', { name: 'x/y', public: true }, { additionalType: 'Star' }),
      event('e1', 'OrganizeAction', { name: 'x/y', public: true }), event('e2', 'OrganizeAction', { name: 'x/y' }),
      event('e3', 'OrganizeAction', { name: 'me/open' }), event('e4', 'OrganizeAction', { name: 'me/closed' }),
      event('e5', 'OrganizeAction', { name: 'me/open', public: false }),
    ]]])).toEqual({ open: 'public', closed: 'private', star: 'public', e1: 'public', e2: 'private', e3: 'public', e4: 'private', e5: 'private' });
  });

  test('arena: a block follows the channel it was found in', () => {
    const channel = (id: string, status: string | null) => ({ id, slug: id, status, created_at: '2024-01-01' });
    const block = (id: string, channel_slug: string | null) => ({ id, channel_slug, created_at: '2024-01-01' });
    expect(labels('arena', [
      [ARENA_CHANNELS, [channel('open', 'public'), channel('mine', 'closed'), channel('secret', 'private'), channel('old', null)]],
      [ARENA_BLOCKS, [block('b1', 'open'), block('b2', 'mine'), block('b3', 'secret'), block('b4', null)]],
    ])).toEqual({ open: 'public', mine: 'public', secret: 'private', old: 'private', b1: 'public', b2: 'public', b3: 'private', b4: 'private' });
  });

  test('mastodon: posts keep their own visibility; favourites and bookmarks are private', () => {
    const status = (id: string, visibility?: string) => ({ id, visibility, content: '<p>x</p>', created_at: '2024-01-01T00:00:00Z', account: { acct: 'me' } });
    expect(labels('mastodon', [[EVENTS_TABLE, [
      statusRow(status('1', 'public'), 'post', 'me'), statusRow(status('2', 'unlisted'), 'post', 'me'),
      statusRow(status('3', 'private'), 'post', 'me'), statusRow(status('4', 'direct'), 'post', 'me'),
      statusRow(status('5'), 'post', 'me'), statusRow({ ...status('6', 'private'), reblog: status('9', 'public') }, 'post', 'me'),
      statusRow(status('7', 'public'), 'favourite', 'me'), statusRow(status('8', 'public'), 'bookmark', 'me'),
    ]]])).toEqual({
      'post-1': 'public', 'post-2': 'unlisted', 'post-3': 'private', 'post-4': 'private', 'post-5': 'private', 'post-6': 'private',
      'favourite-7': 'private', 'bookmark-8': 'private',
    });
  });

  test('bluesky: posts and likes are public records, bookmarks are not', () => {
    expect(labels('bluesky', [[EVENTS_TABLE, [event('p', 'CreateAction', {}), event('l', 'LikeAction', {}), event('b', 'BookmarkAction', {})]]])).toEqual({ p: 'public', l: 'public', b: 'private' });
  });

  test('microblog: published posts only', () => {
    expect(labels('microblog', [[EVENTS_TABLE, [
      event('p', 'CreateAction', {}, { actionStatus: 'published' }), event('b', 'BookmarkAction', {}),
    ]]])).toEqual({ p: 'public', b: 'private' });
  });

  test('twitter: tweets follow the source setting, likes stay private', () => {
    const tables: [TableDef, Row[]][] = [
      [{ name: 'tweets', key: 'id', columns: ['id', 'full_text', 'created_at'] }, [{ id: '1', full_text: 'x' }]],
      [{ name: 'likes', key: 'tweet_id', columns: ['tweet_id', 'full_text', 'expanded_url'] }, [{ tweet_id: '2' }]],
    ];
    const block = tomlBlock('example');
    expect(labels('twitter-example', tables, block)).toEqual({ '1': 'private', '2': 'private' });
    expect(labels('twitter-example', tables, block.replace('visibility = "private"', 'visibility = "public"'))).toEqual({ '1': 'public', '2': 'private' });
  });
});
