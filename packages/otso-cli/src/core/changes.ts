import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDeviceName } from './device.js';
import { getDataRoot, getSourcesDir, readSettings } from './paths.js';

/**
 * How one Mac tells the Mac that holds the index that there's something new.
 *
 * Every sync or ingest that stored new or changed rows writes
 * <sources-dir>/.otso/changes/<device>.json on the share. The indexing Mac
 * (settings.indexDevice) checks those files with `otso index --if-changed`,
 * which a launchd agent runs every minute (`otso schedule install-watch`),
 * and indexes only when some Mac's file differs from what the last index run
 * saw. One file per Mac means two Macs never write the same file, and
 * comparing each file's own timestamp to the one recorded at index time
 * means the two Macs' clocks never have to agree.
 */

export interface ChangeMarker {
  device: string;
  at: string;
  /** Sources this device's latest run changed (informational). */
  sources: string[];
}

export function changesDir(sourcesDir = getSourcesDir()): string {
  return join(sourcesDir, '.otso', 'changes');
}

/** Record that this Mac just stored new rows for `sources`. Never throws. */
export async function markChanged(sources: string[]): Promise<void> {
  if (!sources.length) return;
  try {
    const device = await getDeviceName();
    const dir = changesDir();
    mkdirSync(dir, { recursive: true });
    const marker: ChangeMarker = { device, at: new Date().toISOString(), sources };
    const file = join(dir, `${device}.json`);
    writeFileSync(`${file}.tmp-${process.pid}`, JSON.stringify(marker) + '\n');
    renameSync(`${file}.tmp-${process.pid}`, file);
  } catch {
    // An unreachable share already failed the sync itself; nothing to add.
  }
}

export function readMarkers(sourcesDir = getSourcesDir()): ChangeMarker[] {
  const dir = changesDir(sourcesDir);
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  } catch {
    return [];
  }
  const out: ChangeMarker[] = [];
  for (const f of files) {
    try {
      const m = JSON.parse(readFileSync(join(dir, f), 'utf8')) as ChangeMarker;
      if (typeof m.device === 'string' && typeof m.at === 'string') out.push({ ...m, sources: m.sources ?? [] });
    } catch {
      // being replaced right now; the next check reads it
    }
  }
  return out;
}

/** <data-dir>/otso-index-state.json: each Mac's marker as of the last index run. */
const statePath = () => join(getDataRoot(), 'otso-index-state.json');

interface IndexState {
  seen: Record<string, string>;
  at?: string;
}

function readState(): IndexState {
  try {
    const s = JSON.parse(readFileSync(statePath(), 'utf8'));
    return { seen: s?.seen ?? {}, at: s?.at };
  } catch {
    return { seen: {} };
  }
}

/** Markers newer than the last index run (none when the share isn't there). */
export function pendingChanges(markers = readMarkers()): ChangeMarker[] {
  const { seen } = readState();
  return markers.filter((m) => seen[m.device] !== m.at);
}

/** Call with the markers read before an index run started, once it finished. */
export function recordIndexed(markers: ChangeMarker[]): void {
  const state = readState();
  for (const m of markers) state.seen[m.device] = m.at;
  state.at = new Date().toISOString();
  try {
    if (!existsSync(getDataRoot())) mkdirSync(getDataRoot(), { recursive: true });
    writeFileSync(statePath(), JSON.stringify(state, null, 2) + '\n');
  } catch {
    // worst case the next check indexes once more
  }
}

/**
 * The Mac that holds the index, if it isn't this one. Unset means every Mac
 * indexes for itself, as before indexDevice existed.
 */
export async function remoteIndexDevice(): Promise<string | undefined> {
  const host = readSettings().indexDevice;
  if (!host) return undefined;
  return host === (await getDeviceName()) ? undefined : host;
}
