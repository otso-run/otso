import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';
import { findRepoRoot } from './archived';
import { ApiError } from './v1/http';

/**
 * Running `otso sync` and changing `otso schedule` for the Otso apps. This
 * server never syncs or edits launchd itself: it runs the CLI from the same
 * checkout, so a sync from the phone is exactly a sync typed on this Mac.
 * Contract: specs/protocols/otso-api-v1.md.
 */

const home = () => process.env.HOME || homedir();

/** The CLI to run: $OTSO_CLI (a JSON array, for tests), else bun with this checkout's otso.ts. */
function cli(): string[] {
  if (process.env.OTSO_CLI) {
    const parsed = JSON.parse(process.env.OTSO_CLI);
    if (Array.isArray(parsed) && parsed.every((s) => typeof s === 'string') && parsed.length) return parsed;
  }
  const root = findRepoRoot();
  if (!root) throw new ApiError(503, 'unavailable', "Otso Search can't find the otso checkout it runs from, so it can't run the CLI.");
  const bun = process.env.OTSO_BUN || (['/opt/homebrew/bin/bun', join(home(), '.bun', 'bin', 'bun')].find(existsSync) ?? 'bun');
  return [bun, join(root, 'packages', 'otso-cli', 'bin', 'otso.ts')];
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');

export interface SyncRun {
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
  /** The sources asked for; empty means the ones chosen for this Mac. */
  sources: string[];
  /** The last lines the CLI printed. */
  output: string[];
}

let current: SyncRun | null = null;
const KEEP = 40;

export const syncState = (): SyncRun | null => current && { ...current, output: [...current.output] };

const NAME = /^[a-z0-9][a-z0-9._-]{0,199}$/i;

/** Starts `otso sync [sources...]` in the background. One at a time. */
export function startSync(sources: string[]): SyncRun {
  if (current?.running) throw new ApiError(409, 'busy', 'A sync started from the app is already running.');
  const bad = sources.find((s) => !NAME.test(s));
  if (bad) throw new ApiError(400, 'bad_request', `"${bad.slice(0, 40)}" isn't a source name.`);
  const [cmd, ...args] = cli();
  const run: SyncRun = { running: true, startedAt: new Date().toISOString(), finishedAt: null, ok: null, sources, output: [] };
  const child = spawn(cmd, [...args, 'sync', ...sources], { cwd: findRepoRoot() ?? undefined, env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let partial = '';
  const take = (chunk: Buffer) => {
    const text = partial + stripAnsi(chunk.toString('utf8'));
    const lines = text.split('\n');
    partial = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) run.output.push(line.slice(0, 500));
    if (run.output.length > KEEP) run.output.splice(0, run.output.length - KEEP);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const finish = (ok: boolean, note?: string) => {
    if (!run.running) return;
    if (partial.trim()) run.output.push(partial.slice(0, 500));
    if (note) run.output.push(note);
    if (run.output.length > KEEP) run.output.splice(0, run.output.length - KEEP);
    run.running = false;
    run.ok = ok;
    run.finishedAt = new Date().toISOString();
  };
  child.on('error', (err) => finish(false, `Couldn't start the otso CLI: ${err.message}`));
  child.on('close', (code) => finish(code === 0));
  current = run;
  return syncState()!;
}

export interface Schedule {
  /** Only macOS has the launchd agent `otso schedule` installs. */
  supported: boolean;
  installed: boolean;
  everyMinutes: number | null;
  /** Sources the schedule names; empty means the ones chosen for this Mac. */
  sources: string[];
  /** true or false when pinned with --index/--no-index; null follows index-after-sync. */
  index: boolean | null;
}

/** $OTSO_LAUNCH_AGENTS moves the agent somewhere else, so tests never touch a real schedule. */
const plistFile = () => join(process.env.OTSO_LAUNCH_AGENTS || join(home(), 'Library', 'LaunchAgents'), 'run.otso.sync.plist');

/** The folders a schedule was installed with; reinstalling keeps them, whatever this server runs with. */
const STORAGE_ENV = ['OTSO_CONFIG_DIR', 'OTSO_DATA_DIR', 'OTSO_SOURCES_DIR'] as const;
const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function plistEnv(plist: string): Record<string, string> {
  const dict = plist.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/)?.[1] ?? '';
  const out: Record<string, string> = {};
  for (const m of dict.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) out[unxml(m[1])] = unxml(m[2]);
  return out;
}

/** Reads the agent `otso schedule install` wrote (see otso-cli commands/schedule.ts). */
export async function readSchedule(): Promise<Schedule> {
  const supported = process.platform === 'darwin' || !!process.env.OTSO_CLI;
  let plist: string;
  try {
    plist = await readFile(plistFile(), 'utf8');
  } catch {
    return { supported, installed: false, everyMinutes: null, sources: [], index: null };
  }
  const array = plist.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1] ?? '';
  const args = [...array.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  const after = args.slice(args.indexOf('sync') + 1);
  const interval = Number(plist.match(/<key>StartInterval<\/key>\s*<integer>(\d+)<\/integer>/)?.[1]);
  return {
    supported,
    installed: true,
    everyMinutes: Number.isFinite(interval) && interval > 0 ? Math.round(interval / 60) : null,
    sources: args.includes('sync') ? after.filter((a) => !a.startsWith('-')) : [],
    index: after.includes('--index') ? true : after.includes('--no-index') ? false : null
  };
}

async function installedEnv(): Promise<Record<string, string> | null> {
  try {
    return plistEnv(await readFile(plistFile(), 'utf8'));
  } catch {
    return null;
  }
}

function runCli(args: string[], env: NodeJS.ProcessEnv, timeoutMs = 60_000): Promise<{ ok: boolean; output: string }> {
  const [cmd, ...rest] = cli();
  return new Promise((resolve) => {
    const child = spawn(cmd, [...rest, ...args], { cwd: findRepoRoot() ?? undefined, env: { ...env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, output: err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, output: stripAnsi(out) }); });
  });
}

/** Turns the schedule on at an interval, or off. Sources and indexing stay as they were. */
export async function setSchedule(everyMinutes: number | null): Promise<Schedule> {
  const now = await readSchedule();
  if (!now.supported) throw new ApiError(501, 'unsupported', 'Scheduled syncs need macOS; this server runs elsewhere.');
  const args =
    everyMinutes === null
      ? ['schedule', 'uninstall']
      : ['schedule', 'install', ...now.sources, '--every', String(everyMinutes), ...(now.index === true ? ['--index'] : now.index === false ? ['--no-index'] : [])];
  // An installed agent keeps the folders it was set up with; a new one gets this server's.
  const env: NodeJS.ProcessEnv = { ...process.env };
  const before = now.installed ? await installedEnv() : null;
  if (before) for (const k of STORAGE_ENV) {
    if (before[k]) env[k] = before[k];
    else delete env[k];
  }
  const r = await runCli(args, env);
  if (!r.ok) {
    const last = r.output.trim().split('\n').filter(Boolean).pop() ?? 'otso schedule failed.';
    throw new ApiError(500, 'failed', last.replace(/^✗\s*/, '').slice(0, 300));
  }
  return readSchedule();
}
