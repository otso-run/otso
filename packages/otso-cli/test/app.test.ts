import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { homeSummary, loadAppDataInWorker, MENU, readAppCache, writeAppCache } from '../src/commands/app.js';
import { sandbox } from './helpers.js';

describe('otso app', () => {
  test('home menu has a key per section', () => {
    expect(MENU.map((m) => m.key)).toEqual(['1', '2', '3', '4', '5', 'q']);
    expect(MENU.map((m) => m.id)).toContain('sources');
  });

  test('home line summarises the selection', () => {
    const d = { statuses: [], settings: { indexAfterSync: false }, device: 'm', archived: new Set(['x', 'y']), busy: {} };
    expect(homeSummary(d, 1)).toBe('1 source sync on this Mac · 2 archived · index after sync off');
  });

  test('a bare otso without a terminal prints the command list instead of opening the app', () => {
    let out = '';
    try {
      out = execFileSync('bun', [join(import.meta.dir, '..', 'bin', 'otso.ts')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err: any) {
      out = `${err.stdout ?? ''}${err.stderr ?? ''}`;
    }
    expect(out).toContain('Usage: otso');
    expect(out).toContain('config');
  });

  test('the last read is kept on this Mac and comes back as it was', () => {
    const { root } = sandbox();
    const path = join(root, 'cache', 'app.json');
    expect(readAppCache(path)).toBeNull();
    const statuses = [{ id: 'arena', displayName: 'Are.na', kind: 'api' as const, connected: true, dbExists: true, rows: 7 }];
    writeAppCache({ statuses, settings: {}, device: 'm', archived: new Set(['x']), busy: { arena: { device: 'n', at: 'now' } } }, path);
    const back = readAppCache(path)!;
    expect(back.statuses).toEqual(statuses);
    expect(back.device).toBe('m');
    expect([...back.archived]).toEqual(['x']);
    expect(back.busy.arena.device).toBe('n');
  });

  test('sources are read in a worker thread, so the app keeps taking keys', async () => {
    sandbox();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const d = await loadAppDataInWorker();
    clearInterval(timer);
    expect(d.device).toBe('test-mac');
    expect(d.statuses.some((s) => s.id === 'arena')).toBe(true);
    expect(d.archived).toBeInstanceOf(Set);
    expect(ticks).toBeGreaterThan(0);
  });
});
