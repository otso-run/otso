import type { Archive } from '../core/archive.js';
import type { TableDef } from '../core/chronicle.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * ChatGPT data export (Settings > Data controls > Export data).
 *
 * The email links one zip. Older exports hold a single conversations.json;
 * newer ones shard it into conversations-000.json, conversations-001.json,
 * ... and add codex.json (Codex cloud tasks), group_chats.json, pages/
 * (ChatGPT pages) and library_files.json. Pass the zip or the folder it
 * was extracted to. Uploaded images and audio (file-*.dat) are skipped.
 */

export const CHATGPT_CONVERSATIONS: TableDef = {
  name: 'conversations',
  key: 'id',
  columns: ['id', 'title', 'model', 'is_archived', 'is_starred', 'created_at', 'updated_at', 'message_count', 'summary', 'transcript'],
};

export const CHATGPT_CODEX_TASKS: TableDef = {
  name: 'codex_tasks',
  key: 'id',
  columns: ['id', 'title', 'is_archived', 'created_at', 'turn_count', 'summary', 'transcript'],
};

export const CHATGPT_GROUP_CHATS: TableDef = {
  name: 'group_chats',
  key: 'id',
  columns: ['id', 'name', 'member_count', 'created_at', 'updated_at', 'message_count', 'transcript'],
};

export const CHATGPT_PAGES: TableDef = {
  name: 'pages',
  key: 'id',
  columns: ['id', 'title', 'content', 'created_at', 'updated_at'],
};

/** Files kept in the ChatGPT library: names and types only, no contents. */
export const CHATGPT_LIBRARY_FILES: TableDef = {
  name: 'library_files',
  key: 'id',
  columns: ['id', 'file_name', 'category', 'artifact_type', 'mime_type', 'size_bytes', 'created_at'],
};

const TABLES = [CHATGPT_CONVERSATIONS, CHATGPT_CODEX_TASKS, CHATGPT_GROUP_CHATS, CHATGPT_PAGES, CHATGPT_LIBRARY_FILES];

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/**
 * ChatGPT marks up answers with private-use characters: cite...
 * for citations and widgets, entity["kind","Name",0] for a
 * named thing, and ... around cited spans. Keep entity names and
 * cited text, drop the rest.
 */
export function cleanText(text: string): string {
  return text
    .replace(/entity([^]*)/g, (_, json) => {
      try {
        const v = JSON.parse(json);
        return Array.isArray(v) && typeof v[1] === 'string' ? v[1] : '';
      } catch {
        return '';
      }
    })
    .replace(/[^]*/g, '')
    .replace(/[-]/g, '');
}

/** Unix seconds (ChatGPT's create_time) to ISO; ISO strings pass through. */
export function toIso(t: unknown): string | null {
  if (typeof t === 'number' && Number.isFinite(t) && t > 0) return new Date(t * 1000).toISOString();
  if (typeof t === 'string' && t) {
    const n = Number(t);
    if (Number.isFinite(n) && n > 0) return new Date(n * 1000).toISOString();
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

/** Content types that hold what was said; tool calls, reasoning and context are skipped. */
const SPOKEN = new Set(['text', 'multimodal_text']);

function partText(p: any): string {
  if (typeof p === 'string') return p;
  if (!p || typeof p !== 'object') return '';
  // Voice mode: the transcription of what was said.
  if (p.content_type === 'audio_transcription' && typeof p.text === 'string') return p.text;
  if (p.content_type === 'image_asset_pointer') return '[image]';
  return '';
}

function messageText(msg: any): string {
  const content = msg?.content ?? {};
  if (!SPOKEN.has(content.content_type)) return '';
  const parts: string[] = (content.parts ?? []).map(partText).filter((s: string) => s.trim());
  for (const a of msg.metadata?.attachments ?? []) if (a?.name) parts.push(`[attached: ${a.name}]`);
  return cleanText(parts.join('\n')).trim();
}

function isShown(msg: any): boolean {
  if (!msg) return false;
  const role = msg.author?.role;
  if (role !== 'user' && role !== 'assistant') return false;
  if (msg.metadata?.is_visually_hidden_from_conversation) return false;
  // Assistant messages addressed to a tool are tool calls, not answers.
  if (role === 'assistant' && msg.recipient && msg.recipient !== 'all') return false;
  return true;
}

/**
 * The messages on the branch the conversation was left on. Regenerated or
 * edited replies make the mapping a tree; walking up from current_node gives
 * the branch you last saw. Without it, every message in time order.
 */
export function visibleMessages(conv: any): any[] {
  const mapping = conv?.mapping ?? {};
  const out: any[] = [];
  let id = conv?.current_node;
  const seen = new Set<string>();
  while (id && mapping[id] && !seen.has(id)) {
    seen.add(id);
    if (mapping[id].message) out.push(mapping[id].message);
    id = mapping[id].parent;
  }
  const msgs = out.length
    ? out.reverse()
    : Object.values<any>(mapping)
        .map((n) => n?.message)
        .filter(Boolean)
        .sort((a, b) => (a.create_time ?? 0) - (b.create_time ?? 0));
  return msgs.filter(isShown).filter((m) => messageText(m));
}

const who = (role: string) => (role === 'user' ? 'Me' : 'ChatGPT');

// ---------------------------------------------------------------------------
// Row builders (exported for tests)
// ---------------------------------------------------------------------------

export function conversationRows(conversations: any[]) {
  const rows = [];
  for (const c of conversations) {
    const id = c?.conversation_id ?? c?.id;
    if (!id || !c.mapping) continue;
    const messages = visibleMessages(c);
    const first = messages.find((m) => m.author.role === 'user');
    const created = toIso(c.create_time) ?? toIso(messages[0]?.create_time);
    const model = c.default_model_slug ?? [...messages].reverse().find((m) => m.metadata?.model_slug)?.metadata.model_slug ?? null;
    rows.push({
      id,
      title: c.title || null,
      model,
      is_archived: c.is_archived ?? null,
      is_starred: c.is_starred ?? null,
      created_at: created,
      updated_at: toIso(c.update_time) ?? created,
      message_count: messages.length,
      summary: first ? messageText(first).slice(0, 2000) : '',
      transcript: messages.map((m) => `${who(m.author.role)}: ${messageText(m)}`).join('\n\n'),
    });
  }
  return rows;
}

/** Codex task ids (task_e_<hex>) start with the creation time in hex seconds. */
export function codexTaskDate(id: string): string | null {
  const m = /^task_[a-z]_([0-9a-f]{8})/.exec(id ?? '');
  if (!m) return null;
  const secs = parseInt(m[1], 16);
  // Sanity window: Codex didn't exist before 2025.
  return secs > Date.UTC(2025, 0, 1) / 1000 && secs < Date.now() / 1000 + 86400 ? new Date(secs * 1000).toISOString() : null;
}

function itemsText(items: any[]): string {
  const out: string[] = [];
  for (const it of items ?? []) {
    if (it?.type !== 'message') continue;
    const content = it.content;
    if (typeof content === 'string') out.push(content);
    else for (const c of content ?? []) if (c?.content_type === 'text' && typeof c.text === 'string') out.push(c.text);
  }
  return cleanText(out.join('')).trim();
}

export function codexTaskRows(tasks: any[], fallbackDate: string) {
  const rows = [];
  for (const t of tasks) {
    if (!t?.id) continue;
    const turns: any[] = t.turns ?? [];
    const lines: string[] = [];
    for (const turn of turns) {
      const text = itemsText(turn.role === 'user' ? turn.input_items : turn.output_items);
      if (text) lines.push(`${turn.role === 'user' ? 'Me' : 'Codex'}: ${text}`);
    }
    const firstUser = turns.find((x) => x.role === 'user');
    rows.push({
      id: t.id,
      title: t.title || null,
      is_archived: t.archived ?? null,
      created_at: codexTaskDate(t.id) ?? fallbackDate,
      turn_count: turns.length,
      summary: firstUser ? itemsText(firstUser.input_items).slice(0, 2000) : '',
      transcript: lines.join('\n\n'),
    });
  }
  return rows;
}

export function groupChatRows(chats: any[]) {
  return chats
    .filter((c) => c?.id)
    .map((c) => {
      const messages: any[] = (c.messages ?? [])
        .filter((m: any) => typeof m?.text === 'string' && m.text.trim())
        .sort((a: any, b: any) => String(a.created_at).localeCompare(String(b.created_at)));
      return {
        id: c.id,
        name: c.name || null,
        member_count: (c.members ?? []).length,
        created_at: toIso(c.created_at) ?? toIso(messages[0]?.created_at),
        updated_at: toIso(c.last_action_at ?? c.updated_at),
        message_count: messages.length,
        transcript: messages.map((m) => `${m.role === 'assistant' ? 'ChatGPT' : 'Member'}: ${cleanText(m.text)}`).join('\n\n'),
      };
    });
}

/** pages/<id>/metadata.json for dates, content/current.json for title and text. */
export async function pageRows(archive: Archive) {
  const rows = [];
  for (const meta of archive.find(/(^|\/)pages\/[^/]+\/metadata\.json$/)) {
    const dir = meta.slice(0, -'metadata.json'.length);
    const m = await archive.readJson(meta);
    if (m?.deleted_at) continue;
    let projection: any = {};
    if (archive.files.includes(`${dir}content/current.json`)) {
      projection = (await archive.readJson(`${dir}content/current.json`))?.projection ?? {};
    }
    const content = projection.materialized_search_text || projection.preview || '';
    if (!projection.title && !content) continue;
    rows.push({
      id: m.page_id ?? dir.split('/').slice(-2)[0],
      title: projection.title || null,
      content,
      created_at: toIso(m.created_at),
      updated_at: toIso(projection.updated_at ?? m.updated_at),
    });
  }
  return rows;
}

export function libraryFileRows(files: any[]) {
  return files
    .filter((f) => f?.id && f.file_name && !f.trashed_at)
    .map((f) => ({
      id: f.id,
      file_name: f.file_name,
      category: f.library_file_category ?? null,
      artifact_type: f.library_artifact_type ?? null,
      mime_type: f.mime_type ?? null,
      size_bytes: f.file_size_bytes ?? null,
      created_at: toIso(f.file_upload_time ?? f.record_creation_time),
    }));
}

// ---------------------------------------------------------------------------
// Ingest
// ---------------------------------------------------------------------------

/** When the export was requested, for Codex tasks whose id has no date. */
async function exportDate(archive: Archive): Promise<string> {
  for (const f of archive.find(/(^|\/)sites\/export_manifest\.json$/)) {
    const d = toIso((await archive.readJson(f))?.requested_at);
    if (d) return d;
  }
  // The zip is named <hash>-YYYY-MM-DD-HH-MM-SS-<id>.zip; the folder may keep it.
  const m = /(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/.exec(archive.root);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`;
  return new Date().toISOString();
}

export const chatgpt: Connector = {
  id: 'chatgpt',
  displayName: 'ChatGPT',
  description: 'Conversations, Codex tasks, group chats, pages and library files',
  kind: 'export',
  dbPath: 'chatgpt/chronicle/chronicle.db',
  tables: TABLES,

  exportGuide: {
    url: 'https://chatgpt.com/#settings/DataControls',
    steps: [
      'Open Settings > Data controls',
      'Click "Export data" and confirm',
      'Download the zip from the email (the link expires after 24 hours)',
      'Pass it to otso ingest chatgpt',
    ],
    filePatterns: ['*-20??-??-??-??-??-??-*.zip', 'chatgpt*.zip', 'conversations*.json'],
    wait: 'a few minutes to a day',
  },

  async ingest(ctx, archive) {
    const { store, log } = ctx;
    const stats: RunStats = {};
    for (const t of TABLES) store.ensureTable(t);
    let matched = false;
    const upsert = (def: TableDef, rows: any[], label: string) => {
      matched = true;
      addStats(stats, def.name, store.upsert(def, rows));
      log(`${rows.length} ${label}`);
    };

    // conversations.json (older) or conversations-000.json, -001.json, ... (newer).
    const shards = archive.find(/(^|\/)conversations(-\d+)?\.json$/);
    let conversations = 0;
    for (const f of shards) {
      const data = await archive.readJson(f);
      const rows = conversationRows(Array.isArray(data) ? data : []);
      if (!rows.length) continue;
      matched = true;
      addStats(stats, CHATGPT_CONVERSATIONS.name, store.upsert(CHATGPT_CONVERSATIONS, rows));
      conversations += rows.length;
    }
    if (conversations) log(`${conversations} conversations`);

    const fallback = await exportDate(archive);
    for (const f of archive.find(/(^|\/)codex\.json$/)) {
      const data = await archive.readJson(f);
      if (Array.isArray(data) && data.length) upsert(CHATGPT_CODEX_TASKS, codexTaskRows(data, fallback), 'Codex tasks');
    }

    for (const f of archive.find(/(^|\/)group_chats\.json$/)) {
      const data = await archive.readJson(f);
      const chats = Array.isArray(data) ? data : data?.chats ?? [];
      if (chats.length) upsert(CHATGPT_GROUP_CHATS, groupChatRows(chats), 'group chats');
    }

    const pages = await pageRows(archive);
    if (pages.length) upsert(CHATGPT_PAGES, pages, 'pages');

    for (const f of archive.find(/(^|\/)library_files\.json$/)) {
      const data = await archive.readJson(f);
      if (Array.isArray(data) && data.length) upsert(CHATGPT_LIBRARY_FILES, libraryFileRows(data), 'library files');
    }

    if (!matched) log('Nothing otso reads in this file');
    return stats;
  },
};
