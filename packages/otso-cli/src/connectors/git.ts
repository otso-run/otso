import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { getDeviceName } from '../core/device.js';
import { expandHome, homeDir, readSettings } from '../core/paths.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, NotOnThisMacError } from './util.js';

/**
 * Commits in the git repositories on this Mac.
 *
 * Repositories are found under settings.gitRoots (default ~/GitHub,
 * ~/Developer, ~/Projects, ~/Code and ~/src), up to three folders deep.
 * Only your own commits are kept: those whose author email is in
 * settings.gitAuthors, else your global git user.email. With neither set,
 * every commit is kept.
 *
 * Commits are keyed on their hash, so the same repository cloned on two
 * Macs (or in two worktrees) is stored once, in one shared source. After
 * the first sync, each repository is read only from a week before the
 * previous sync (by commit date), which also catches rebased branches.
 */

const DEFAULT_ROOTS = ['~/GitHub', '~/Developer', '~/Projects', '~/Code', '~/src'];
const DEPTH = 3;
const SEP = '\u001f';
const END = '\u001e';
const CURSOR = 'last_sync';

export function gitRoots(): string[] {
  return (readSettings().gitRoots ?? DEFAULT_ROOTS).map(expandHome);
}

/** Folders holding a .git directory (worktrees and submodules, which have a .git file, are skipped). */
export function findRepos(roots: string[], depth = DEPTH): string[] {
  const out: string[] = [];
  const visit = (dir: string, d: number) => {
    let entries: import('node:fs').Dirent[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === '.git' && e.isDirectory())) return void out.push(dir);
    if (d >= depth) return;
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      visit(join(dir, e.name), d + 1);
    }
  };
  for (const r of roots) if (existsSync(r)) visit(r, 0);
  return out;
}

/** git@github.com:owner/repo.git or https://github.com/owner/repo -> https://github.com/owner/repo */
export function webUrl(remote: string | null): string | null {
  if (!remote) return null;
  const m = remote.trim().match(/^(?:git@|ssh:\/\/git@|https?:\/\/(?:[^@/]+@)?)([^:/]+)[:/](.+?)(?:\.git)?\/?$/);
  if (!m || !/github|gitlab|codeberg|bitbucket|sr\.ht/.test(m[1])) return null;
  return `https://${m[1]}/${m[2]}`;
}

const FORMAT = END + ['%H', '%an', '%ae', '%aI', '%cI', '%D', '%s', '%b'].join(SEP) + SEP;

/** Parse `git log --format=FORMAT --shortstat` output: each commit, then its shortstat line. */
export function parseLog(out: string, repo: string, url: string | null) {
  const rows = [];
  for (const chunk of out.split(END)) {
    const parts = chunk.split(SEP);
    if (parts.length < 9) continue;
    const [hash, name, email, authored, committed, refs, subject, body, tail] = parts;
    const stat = tail.match(/\d+ files? changed[^\n]*/)?.[0] ?? null;
    rows.push({
      source_id: `commit-${hash}`,
      type: 'CreateAction',
      source: 'git',
      additionalType: 'Commit',
      name: subject,
      description: body.trim(),
      startTime: iso(authored),
      endTime: iso(committed),
      agent: { name, email },
      object: { repo, hash, url: url ? `${url}/commit/${hash}` : null, stat, refs: refs || null },
    });
  }
  return rows;
}

async function authors(): Promise<string[]> {
  const fromSettings = readSettings().gitAuthors;
  if (fromSettings?.length) return fromSettings;
  const r = await execa('git', ['config', '--global', 'user.email'], { reject: false });
  return r.stdout.trim() ? [r.stdout.trim()] : [];
}

export const git: Connector = {
  id: 'git',
  displayName: 'Git',
  description: 'Your commits in the repositories on this Mac',
  kind: 'local',
  dbPath: 'git/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  get localPaths() {
    return gitRoots().filter((r) => existsSync(r) && statSync(r).isDirectory());
  },

  async sync({ store, full, log }) {
    const repos = findRepos(gitRoots());
    if (!repos.length) throw new NotOnThisMacError('Git repositories (set gitRoots in settings.json)');
    const who = await authors();
    // Each repository on each Mac keeps its own cursor, so a repository that
    // is new (just cloned, newly under gitRoots, or first seen on this Mac)
    // gets its whole history on its first sync.
    const device = await getDeviceName();
    const startedAt = new Date().toISOString();
    const stats: RunStats = {};
    let commits = 0;
    let withCommits = 0;
    for (const dir of repos) {
      const remote = await execa('git', ['-C', dir, 'remote', 'get-url', 'origin'], { reject: false });
      const url = webUrl(remote.exitCode === 0 ? remote.stdout : null);
      const repo = url ? url.replace(/^https:\/\/[^/]+\//, '') : basename(dir);
      const key = `${CURSOR}:${device}:${dir}`;
      const last = full ? null : store.getState(key);
      const since = last ? new Date(Date.parse(last) - 7 * 86400_000).toISOString() : null;
      const args = ['-C', dir, 'log', '--all', '--no-merges', `--format=${FORMAT}`, '--shortstat'];
      for (const a of who) args.push(`--author=<${a}>`);
      if (since) args.push(`--since=${since}`);
      const res = await execa('git', args, { reject: false, maxBuffer: 512 * 1024 * 1024 });
      if (res.exitCode !== 0) continue; // empty repository, or not readable
      store.setState(key, startedAt);
      const rows = parseLog(res.stdout, repo, url);
      if (!rows.length) continue;
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
      commits += rows.length;
      withCommits++;
    }
    log(
      `${commits.toLocaleString()} commits in ${withCommits} of ${repos.length} repositories under ${gitRoots().map((r) => r.replace(homeDir(), '~')).join(', ')}` +
        (who.length ? '' : ' (every author: set gitAuthors in settings.json to keep only yours)')
    );
    return stats;
  },
};
