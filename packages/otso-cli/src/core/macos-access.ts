import { closeSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { expandHome, homeDir } from './paths.js';

/**
 * macOS guards other apps' data folders (~/Library/Containers and
 * ~/Library/Group Containers). A process without Full Disk Access that reads
 * one gets the "would like to access data from other apps" alert, and Allow
 * only lasts for that one process. A scheduled sync is a new process every
 * run, so without Full Disk Access it would ask every hour. These helpers let
 * a scheduled run skip those sources instead of asking.
 */

/** Set in the launchd agents that `otso schedule` writes. */
export const SCHEDULED_ENV = 'OTSO_SCHEDULED';

/** True when launchd started this run (no one is at the keyboard to answer an alert). */
export function isScheduledRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SCHEDULED_ENV] === '1' || (env.XPC_SERVICE_NAME ?? '').startsWith('run.otso.');
}

const containerRoots = () => [join(homeDir(), 'Library', 'Containers'), join(homeDir(), 'Library', 'Group Containers')];

/** Whether a path (~ allowed) is inside another app's container. */
export function isOtherAppsData(path: string): boolean {
  const full = expandHome(path);
  return containerRoots().some((root) => full === root || full.startsWith(root + '/'));
}

/**
 * The container folder itself (~/Library/Containers/<app> or
 * ~/Library/Group Containers/<group>), which can be looked up without an
 * alert; only what's inside is guarded.
 */
export function containerFolder(path: string): string | null {
  const full = expandHome(path);
  for (const root of containerRoots()) {
    if (!full.startsWith(root + '/')) continue;
    const name = full.slice(root.length + 1).split('/')[0];
    return name ? join(root, name) : null;
  }
  return null;
}

/** A source that can only be read from other apps' containers. */
export function readsOnlyOtherAppsData(localPaths: string[] | undefined): boolean {
  return !!localPaths?.length && localPaths.every(isOtherAppsData);
}

/**
 * Whether this process has Full Disk Access. The user's TCC database can only
 * be opened with it, and trying never shows an alert. Off macOS, or when the
 * file isn't there to test, assume yes.
 */
export function hasFullDiskAccess(): boolean {
  if (process.platform !== 'darwin') return true;
  try {
    closeSync(openSync(join(homeDir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db'), 'r'));
    return true;
  } catch (err: any) {
    return !(err?.code === 'EPERM' || err?.code === 'EACCES');
  }
}

let cached: boolean | undefined;
/** A scheduled run without Full Disk Access: stay out of other apps' containers. */
export function avoidOtherAppsData(): boolean {
  if (!isScheduledRun()) return false;
  cached ??= !hasFullDiskAccess();
  return cached;
}

/** How to stop the alert for good, naming the binary launchd runs. */
export function fullDiskAccessHint(binary = process.execPath): string {
  return `Give ${binary} Full Disk Access in System Settings > Privacy & Security > Full Disk Access (+, then ⌘⇧G to paste the path)`;
}
