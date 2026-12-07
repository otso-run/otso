import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ChronicleStore, EVENTS_TABLE } from '../src/core/chronicle.js';
import { sourceStatuses } from '../src/core/runner.js';
import { sandbox } from './helpers.js';

test('a source database that cannot be read does not stop the status listing', async () => {
  const { sources } = sandbox();
  // Stands in for a file another Mac is replacing on the share mid-read.
  const db = join(sources, 'things/chronicle/chronicle.db');
  mkdirSync(join(db, '..'), { recursive: true });
  writeFileSync(db, 'not a sqlite database'.repeat(100));
  const statuses = await sourceStatuses();
  const things = statuses.find((s) => s.id === 'things')!;
  expect(things.dbExists).toBe(true);
  expect(things.lastRun).toBeUndefined();
});

function pinboardDb(sources: string, rows: number, rowCounts?: Record<string, number>) {
  const path = join(sources, 'pinboard/chronicle/chronicle.db');
  const store = ChronicleStore.open(path);
  store.upsert(EVENTS_TABLE, Array.from({ length: rows }, (_, i) => ({ source_id: `p${i}`, title: `t${i}` })));
  store.setState('last_run', JSON.stringify({ kind: 'sync', at: '2026-01-01T00:00:00.000Z', device: 'other-mac' }));
  if (rowCounts) store.setState('row_counts', JSON.stringify(rowCounts));
  store.close();
  return path;
}

test('status takes the row totals the last sync saved instead of counting', async () => {
  const { sources } = sandbox();
  pinboardDb(sources, 3, { events: 1234 });
  const s = (await sourceStatuses()).find((x) => x.id === 'pinboard')!;
  expect(s.rows).toBe(1234);
  expect(s.lastRun?.device).toBe('other-mac');
});

test('without saved totals, status still shows how many rows a database holds', async () => {
  const { sources } = sandbox();
  pinboardDb(sources, 5);
  const s = (await sourceStatuses()).find((x) => x.id === 'pinboard')!;
  expect(s.rows).toBe(5);
  expect(s.lastRun?.kind).toBe('sync');
});

test('reading status never writes to a source database', async () => {
  const { sources } = sandbox();
  const path = pinboardDb(sources, 2);
  const before = readFileSync(path);
  const mtime = statSync(path).mtimeMs;
  await sourceStatuses();
  expect(statSync(path).mtimeMs).toBe(mtime);
  expect(readFileSync(path).equals(before)).toBe(true);
  expect(existsSync(`${path}-journal`)).toBe(false);
});
