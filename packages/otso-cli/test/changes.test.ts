import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox } from './helpers.js';
import { changesDir, markChanged, pendingChanges, readMarkers, recordIndexed, remoteIndexDevice } from '../src/core/changes.js';
import { writeSettings } from '../src/core/paths.js';
import { launchdPlist, WATCH_LABEL, WATCH_SECONDS } from '../src/commands/schedule.js';

describe('change markers', () => {
  test('a sync leaves a marker that stays pending until an index run records it', async () => {
    sandbox();
    expect(pendingChanges()).toEqual([]);

    await markChanged(['arena', 'safari-test-mac']);
    const markers = readMarkers();
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ device: 'test-mac', sources: ['arena', 'safari-test-mac'] });
    expect(pendingChanges()).toHaveLength(1);

    recordIndexed(markers);
    expect(pendingChanges()).toEqual([]);
  });

  test("another Mac's marker is pending on its own, whatever either clock says", async () => {
    sandbox();
    await markChanged(['arena']);
    recordIndexed(readMarkers());

    // The other Mac's clock is behind: still a change, because it's compared to
    // what was recorded for that Mac, not to this Mac's time.
    mkdirSync(changesDir(), { recursive: true });
    writeFileSync(join(changesDir(), 'other-mac.json'), JSON.stringify({ device: 'other-mac', at: '2001-01-01T00:00:00Z', sources: ['helium-other-mac'] }));
    expect(pendingChanges().map((m) => m.device)).toEqual(['other-mac']);
  });

  test('nothing changed means no marker', async () => {
    sandbox();
    await markChanged([]);
    expect(readMarkers()).toEqual([]);
  });

  test('index-device names the Mac that indexes; unset or this Mac means index here', async () => {
    sandbox();
    expect(await remoteIndexDevice()).toBeUndefined();
    await writeSettings({ device: 'test-mac', indexDevice: 'test-mac' });
    expect(await remoteIndexDevice()).toBeUndefined();
    await writeSettings({ device: 'test-mac', indexDevice: 'other-mac' });
    expect(await remoteIndexDevice()).toBe('other-mac');
  });
});

describe('watch agent', () => {
  test('runs index --if-changed every minute under its own label and log', () => {
    const plist = launchdPlist({
      bun: '/bin/bun',
      entry: '/repo/otso.ts',
      workingDirectory: '/repo',
      sources: [],
      everyMinutes: 1,
      everySeconds: WATCH_SECONDS,
      label: WATCH_LABEL,
      command: ['index', '--if-changed', '--quiet'],
      log: '/logs/index-watch.log',
    });
    expect(plist).toContain(`<string>${WATCH_LABEL}</string>`);
    expect(plist).toContain('<string>--if-changed</string>');
    expect(plist).not.toContain('<string>sync</string>');
    expect(plist).toContain(`<integer>${WATCH_SECONDS}</integer>`);
    expect(plist).toContain('<string>/logs/index-watch.log</string>');
  });
});
