import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { expandHome, homeDir } from '../core/paths.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, NotOnThisMacError, shortHash } from './util.js';

/**
 * Coding-agent sessions saved on this Mac, one events row per session:
 *
 *   Claude Code  ~/.claude/projects/<project>/<session>.jsonl
 *   Codex CLI    ~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-*.jsonl
 *   Gemini CLI   ~/.gemini/tmp/<project hash>/chats/session-*.json
 *
 * The row's text is the conversation: what you typed and what the agent
 * answered. Tool calls are reduced to their names, and tool output, file
 * contents and injected reminders are left out, so a session stays
 * searchable without storing every file the agent read. Text is capped at
 * 200 KB per session.
 *
 * These folders aren't synced between Macs, so each Mac writes its own
 * agent-sessions-<device> source. A sync re-reads only files whose size or
 * modification time changed. Sessions whose file is gone are kept: Claude
 * Code deletes transcripts after 30 days by default, and keeping them past
 * that is much of the point.
 */

const MAX_TEXT = 200 * 1024;

interface Turn {
  role: 'user' | 'assistant';
  text: string;
  at?: string | null;
}

export interface Session {
  id: string;
  agent: string;
  title: string | null;
  cwd: string | null;
  branch: string | null;
  model: string | null;
  turns: Turn[];
  tools: Map<string, number>;
}

const REMINDERS = /<(system-reminder|command-[a-z-]+|local-command-[a-z-]+|user-prompt-submit-hook|environment_context|user_instructions)>[\s\S]*?<\/\1>/g;
const clean = (s: string) => s.replace(REMINDERS, '').trim();

function blocks(content: unknown, session: Session): string {
  if (typeof content === 'string') return clean(content);
  if (!Array.isArray(content)) return '';
  const out: string[] = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    const t = (b as any).type;
    if ((t === 'text' || t === 'input_text' || t === 'output_text') && typeof (b as any).text === 'string') out.push(clean((b as any).text));
    else if (t === 'tool_use' || t === 'function_call') {
      const name = (b as any).name ?? 'tool';
      session.tools.set(name, (session.tools.get(name) ?? 0) + 1);
    }
  }
  return out.filter(Boolean).join('\n');
}

function lines(raw: string): any[] {
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a half-written last line while the agent is running
    }
  }
  return out;
}

export function parseClaudeCode(raw: string, file: string): Session {
  const s: Session = { id: basename(file, '.jsonl'), agent: 'Claude Code', title: null, cwd: null, branch: null, model: null, turns: [], tools: new Map() };
  for (const e of lines(raw)) {
    if (e.type === 'summary' && e.summary && !s.title) s.title = e.summary;
    if (e.sessionId) s.id = e.sessionId;
    s.cwd ??= e.cwd ?? null;
    s.branch ??= e.gitBranch || null;
    if (e.isMeta || e.isSidechain) continue;
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    if (e.message?.model) s.model = e.message.model;
    const text = blocks(e.message?.content, s);
    if (text) s.turns.push({ role: e.type, text, at: iso(e.timestamp) });
  }
  return s;
}

export function parseCodex(raw: string, file: string): Session {
  const s: Session = { id: basename(file, '.jsonl').replace(/^rollout-/, ''), agent: 'Codex', title: null, cwd: null, branch: null, model: null, turns: [], tools: new Map() };
  for (const e of lines(raw)) {
    const p = e.payload ?? e;
    if (e.type === 'session_meta' || (p.id && p.instructions !== undefined && !p.type)) {
      s.id = p.id ?? s.id;
      s.cwd ??= p.cwd ?? null;
      s.branch ??= p.git?.branch ?? null;
      continue;
    }
    if (e.type === 'turn_context') s.model = p.model ?? s.model;
    if (p.type === 'function_call') blocks([p], s);
    if (p.type !== 'message' || (p.role !== 'user' && p.role !== 'assistant')) continue;
    const text = blocks(p.content, s);
    if (text) s.turns.push({ role: p.role, text, at: iso(e.timestamp) });
  }
  return s;
}

export function parseGemini(raw: string, file: string): Session {
  const s: Session = { id: basename(file, '.json'), agent: 'Gemini CLI', title: null, cwd: null, branch: null, model: null, turns: [], tools: new Map() };
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return s;
  }
  s.id = data.sessionId ?? s.id;
  for (const m of data.messages ?? []) {
    const role = m.type === 'user' ? 'user' : m.type === 'gemini' ? 'assistant' : null;
    if (!role) continue;
    if (m.model) s.model = m.model;
    for (const t of m.toolCalls ?? []) blocks([{ type: 'tool_use', name: t.name }], s);
    const text = typeof m.content === 'string' ? clean(m.content) : blocks(m.content, s);
    if (text) s.turns.push({ role, text, at: iso(m.timestamp) });
  }
  return s;
}

const tilde = (p: string | null) => (p ? p.replace(homeDir(), '~') : null);

export function sessionRow(s: Session, file: string, mtime: string) {
  const firstPrompt = s.turns.find((t) => t.role === 'user')?.text ?? '';
  const who = s.agent === 'Claude Code' ? 'Claude' : s.agent === 'Codex' ? 'Codex' : 'Gemini';
  let text = s.turns.map((t) => `${t.role === 'user' ? 'You' : who}: ${t.text}`).join('\n\n');
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT);
  const times = s.turns.map((t) => t.at).filter(Boolean) as string[];
  const project = s.cwd ? basename(s.cwd) : null;
  return {
    source_id: `agent-${shortHash(s.agent, s.id)}`,
    type: 'CreateAction',
    source: 'agent-sessions',
    additionalType: s.agent,
    name: (s.title || firstPrompt.split('\n')[0] || 'Session').slice(0, 160),
    text,
    startTime: times[0] ?? mtime,
    endTime: times[times.length - 1] ?? mtime,
    object: {
      agent: s.agent,
      project,
      cwd: tilde(s.cwd),
      branch: s.branch,
      model: s.model,
      prompts: s.turns.filter((t) => t.role === 'user').length,
      tools: Object.fromEntries([...s.tools].sort((a, b) => b[1] - a[1])),
      file: tilde(file),
      mtime,
    },
  };
}

interface Kind {
  root: string;
  match: RegExp;
  parse: (raw: string, file: string) => Session;
}

export const AGENT_FOLDERS: Kind[] = [
  { root: '~/.claude/projects', match: /\.jsonl$/, parse: parseClaudeCode },
  { root: '~/.codex/sessions', match: /^rollout-.*\.jsonl$/, parse: parseCodex },
  { root: '~/.gemini/tmp', match: /^session-.*\.json$/, parse: parseGemini },
];

function* walk(dir: string, match: RegExp, depth = 0): Generator<string> {
  if (depth > 6) return;
  let entries: import('node:fs').Dirent[] = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p, match, depth + 1);
    else if (e.isFile() && match.test(e.name)) yield p;
  }
}

export const agentSessions: Connector = {
  id: 'agent-sessions',
  displayName: 'Coding agents',
  description: 'Claude Code, Codex and Gemini CLI sessions on this Mac',
  kind: 'local',
  perDevice: true,
  dbPath: 'agent-sessions/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  get localPaths() {
    return AGENT_FOLDERS.map((k) => k.root);
  },

  async sync({ store, full, log }) {
    const roots = AGENT_FOLDERS.filter((k) => existsSync(expandHome(k.root)));
    if (!roots.length) throw new NotOnThisMacError('Claude Code, Codex or Gemini CLI');
    // file -> "mtime|size" as stored, so unchanged sessions aren't re-read.
    const known = new Map<string, { key: string; stamp: string }>();
    for (const r of store.db.query(`SELECT source_id, json_extract(object, '$.file') AS file, json_extract(object, '$.stamp') AS stamp FROM events`).all() as any[]) {
      if (r.file) known.set(r.file, { key: r.source_id, stamp: r.stamp });
    }
    const seen = new Set<string>();
    const counts: Record<string, number> = {};
    let changed = 0;
    const rows = function* () {
      for (const kind of roots) {
        for (const file of walk(expandHome(kind.root), kind.match)) {
          let st;
          try {
            st = statSync(file);
          } catch {
            continue;
          }
          const shown = tilde(file)!;
          const stamp = `${Math.floor(st.mtimeMs)}|${st.size}`;
          const prev = known.get(shown);
          if (!full && prev?.stamp === stamp) {
            seen.add(prev.key);
            continue;
          }
          const session = kind.parse(readFileSync(file, 'utf8'), file);
          if (!session.turns.length) continue;
          const row = sessionRow(session, file, iso(st.mtimeMs)!);
          (row.object as any).stamp = stamp;
          seen.add(row.source_id);
          counts[session.agent] = (counts[session.agent] ?? 0) + 1;
          changed++;
          yield row;
        }
      }
    };
    const stats: RunStats = {};
    addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows()));
    const by = Object.entries(counts).map(([a, n]) => `${n.toLocaleString()} ${a}`).join(', ');
    log(`${seen.size.toLocaleString()} sessions, ${changed.toLocaleString()} new or changed${by ? ` (${by})` : ''}`);
    return stats;
  },
};

