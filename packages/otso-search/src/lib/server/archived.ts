import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { homedir } from 'os';
import { existsSync } from 'fs';
import { dirname, isAbsolute, join, resolve } from 'path';

/**
 * Archived sources live in <sources-dir>/archived.json, shared by every Mac
 * that syncs into that sources-dir. `otso archive` writes the same file; see
 * packages/otso-cli/src/core/archived.ts.
 *
 * sources-dir is found the way the CLI finds it (packages/otso-cli/src/core/paths.ts):
 * $OTSO_SOURCES_DIR, then sourcesDir in ~/.otso/config/settings.json, then
 * <data-dir>/sources, where data-dir is $OTSO_DATA_DIR, then dataDir in
 * settings.json, then data/ in the checkout this server runs from, then
 * ~/.otso/data.
 */

const home = () => process.env.HOME || homedir();
const expand = (p: string) => (p === '~' ? home() : p.startsWith('~/') ? join(home(), p.slice(2)) : p);
const abs = (p: string) => (isAbsolute(expand(p)) ? expand(p) : resolve(expand(p)));

async function readSettings(): Promise<{ sourcesDir?: unknown; dataDir?: unknown }> {
  const configDir = process.env.OTSO_CONFIG_DIR || join(home(), '.otso', 'config');
  try {
    return JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8')) ?? {};
  } catch {
    return {};
  }
}

/** The checkout holding data/config/sources.toml, from the working directory up. */
export function findRepoRoot(start = process.cwd()): string | null {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, 'data', 'config', 'sources.toml'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export async function sourcesDir(): Promise<string> {
  if (process.env.OTSO_SOURCES_DIR) return abs(process.env.OTSO_SOURCES_DIR);
  const settings = await readSettings();
  if (typeof settings.sourcesDir === 'string') return abs(settings.sourcesDir);
  if (process.env.OTSO_DATA_DIR) return join(abs(process.env.OTSO_DATA_DIR), 'sources');
  if (typeof settings.dataDir === 'string') return join(abs(settings.dataDir), 'sources');
  const repo = findRepoRoot();
  if (repo) return join(repo, 'data', 'sources');
  return join(home(), '.otso', 'data', 'sources');
}

const archivedFile = async () => join(await sourcesDir(), 'archived.json');

export function isArchived(name: string, archived: string[]): boolean {
  return archived.some((a) => name === a || name.startsWith(`${a}-`));
}

export async function getArchived(): Promise<string[]> {
  try {
    const list = JSON.parse(await readFile(await archivedFile(), 'utf8')).archived;
    return Array.isArray(list) ? list.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * Archive or unarchive one source. Unarchiving also removes any broader
 * entry that covers it (unarchiving safari-old-mac when "safari" is archived
 * removes "safari").
 */
export async function setArchived(source: string, archived: boolean): Promise<string[]> {
  const current = await getArchived();
  const next = (archived ? [...new Set([...current, source])] : current.filter((a) => !isArchived(source, [a]))).sort();
  const dir = await sourcesDir();
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'archived.json');
  // Write beside it and rename, so an interrupted write can't leave half a file
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ archived: next }, null, 2) + '\n');
  await rename(tmp, file);
  return next;
}
