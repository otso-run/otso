import { readFile } from 'fs/promises';
import { homedir } from 'os';
import { dirname, join } from 'path';
import { getCoverage } from '$lib/search/coverage';
import { getArchived, isArchived } from '../archived';
import { getCategoryInfo, getSourceInfo } from '$lib/data/sources';

/** What the API says about one source. */
export interface SourceStatus {
  name: string;
  /** What people call the source, and the group it belongs to, such as Listening or Messages. */
  label: string;
  category: string;
  /** Entries with a date, and without one. */
  total: number;
  undated: number;
  firstDate: string | null;
  lastDate: string | null;
  archived: boolean;
  /** The last sync or ingest of this source on the Mac that runs this server, if it logged one. */
  lastSync: { at: string; ok: boolean; error?: string; device?: string } | null;
}

const dayToIso = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

interface Run {
  kind?: string;
  started_at?: string;
  device?: string;
  sources?: { name?: string; ok?: boolean; error?: string }[];
}

const logFile = () => {
  const configDir = process.env.OTSO_CONFIG_DIR || join(process.env.HOME || homedir(), '.otso', 'config');
  return join(process.env.OTSO_LOG_DIR || join(dirname(configDir), 'logs'), 'runs.jsonl');
};

/** The latest sync or ingest per source from ~/.otso/logs/runs.jsonl (see otso-cli core/runlog.ts). */
export async function lastSyncs(): Promise<Map<string, SourceStatus['lastSync']>> {
  const out = new Map<string, SourceStatus['lastSync']>();
  let text: string;
  try {
    text = await readFile(logFile(), 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let run: Run;
    try {
      run = JSON.parse(line);
    } catch {
      continue;
    }
    if ((run.kind !== 'sync' && run.kind !== 'ingest') || !run.started_at) continue;
    for (const s of run.sources ?? []) {
      if (!s.name) continue;
      // Lines are oldest first, so later ones replace earlier ones
      out.set(s.name, {
        at: run.started_at,
        ok: s.ok !== false,
        ...(s.error ? { error: s.error } : {}),
        ...(run.device ? { device: run.device } : {})
      });
    }
  }
  return out;
}

/** A search source (safari-desk-mac) inherits the run of the sync source it came from (safari). */
function syncFor(name: string, runs: Map<string, SourceStatus['lastSync']>): SourceStatus['lastSync'] {
  if (runs.has(name)) return runs.get(name)!;
  let best: string | null = null;
  for (const key of runs.keys()) if (name.startsWith(`${key}-`) && (!best || key.length > best.length)) best = key;
  return best ? runs.get(best)! : null;
}

export async function sourceStatuses(): Promise<SourceStatus[]> {
  const [coverage, archived, runs] = await Promise.all([getCoverage(), getArchived(), lastSyncs()]);
  return coverage.sources.map((s) => {
    const info = getSourceInfo(s.source);
    return {
      name: s.source,
      label: info.label,
      category: getCategoryInfo(info.cat).name,
      total: s.total,
      undated: s.undated,
      firstDate: s.days.length ? dayToIso(s.firstDay) : null,
      lastDate: s.days.length ? dayToIso(s.lastDay) : null,
      archived: isArchived(s.source, archived),
      lastSync: syncFor(s.source, runs)
    };
  });
}
