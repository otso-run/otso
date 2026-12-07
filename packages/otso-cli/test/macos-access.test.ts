import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveLocalPath } from '../src/connectors/util.js';
import {
  containerFolder,
  isOtherAppsData,
  isScheduledRun,
  readsOnlyOtherAppsData,
} from '../src/core/macos-access.js';

const realHome = process.env.HOME;
afterEach(() => {
  process.env.HOME = realHome;
});

describe('other apps’ data on macOS', () => {
  test('a run is scheduled when launchd started it from an otso agent', () => {
    expect(isScheduledRun({ OTSO_SCHEDULED: '1' })).toBe(true);
    expect(isScheduledRun({ XPC_SERVICE_NAME: 'run.otso.sync' })).toBe(true);
    expect(isScheduledRun({ XPC_SERVICE_NAME: 'com.mitchellh.ghostty' })).toBe(false);
    expect(isScheduledRun({})).toBe(false);
  });

  test('tells container paths from other Library paths', () => {
    expect(isOtherAppsData('~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite')).toBe(true);
    expect(isOtherAppsData('~/Library/Containers/com.omnigroup.OmniFocus4/Data/x')).toBe(true);
    expect(isOtherAppsData('~/Library/Safari/History.db')).toBe(false);
    expect(isOtherAppsData('~/Library/ContainersElsewhere/x')).toBe(false);
    expect(containerFolder('~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite')).toEndWith(
      '/Library/Group Containers/group.com.apple.notes'
    );
    expect(containerFolder('~/Library/Safari/History.db')).toBeNull();
  });

  test('only a source with no path outside a container is skipped up front', () => {
    expect(readsOnlyOtherAppsData(['~/Library/Group Containers/a/db', '~/Library/Containers/b/db'])).toBe(true);
    // reMarkable can also live outside the app's container.
    expect(readsOnlyOtherAppsData(['~/Library/Containers/b/db', '~/Library/Application Support/remarkable'])).toBe(false);
    expect(readsOnlyOtherAppsData([])).toBe(false);
    expect(readsOnlyOtherAppsData(undefined)).toBe(false);
  });

  test('outside a scheduled run, paths resolve by looking inside the container as before', () => {
    process.env.HOME = mkdtempSync(join(tmpdir(), 'otso-home-'));
    mkdirSync(join(process.env.HOME, 'Library/Group Containers/group.example'), { recursive: true });
    // The container exists but the file doesn't, so it isn't found.
    expect(resolveLocalPath('~/Library/Group Containers/group.example/app.sqlite')).toBeNull();
  });
});
