import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Archive } from '../core/archive.js';
import { EVENTS_TABLE } from '../core/chronicle.js';
import { avoidOtherAppsData, fullDiskAccessHint, isOtherAppsData } from '../core/macos-access.js';
import { expandHome, readSettings } from '../core/paths.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats, NotOnThisMacError } from './util.js';

/**
 * reMarkable documents, notebooks and highlights, read from the files the
 * reMarkable desktop app keeps in sync on this Mac (no cloud API: the
 * reMarkable cloud's is undocumented). The same layout is on the tablet at
 * /home/root/.local/share/remarkable/xochitl, so a folder copied off it
 * works with `otso ingest remarkable <folder>` too.
 *
 * Per document:  <id>.metadata  name, folder, type, times, deleted flag
 *                <id>.content   file type, pages, tags, title and authors
 *                <id>.highlights/<page>.json   highlighted text (PDF/EPUB)
 * Highlights the newest firmware writes only inside .rm page files, and
 * handwriting, aren't read. Deleted documents and the trash are skipped.
 * Keys are the document ids, so the app and a tablet copy line up.
 */

const DEFAULT_DIRS = [
  '~/Library/Containers/com.remarkable.desktop/Data/Library/Application Support/remarkable/desktop',
  '~/Library/Application Support/remarkable/desktop',
];

export function remarkableDirs(): string[] {
  const custom = readSettings().remarkableDir;
  return (custom ? [custom] : DEFAULT_DIRS).map(expandHome);
}

interface Files {
  list: string[];
  read(rel: string): string | null;
}

function folderFiles(root: string): Files {
  const list: string[] = [];
  for (const name of readdirSync(root)) {
    list.push(name);
    if (name.endsWith('.highlights')) {
      try {
        for (const f of readdirSync(join(root, name))) list.push(`${name}/${f}`);
      } catch {
        // not a folder
      }
    }
  }
  return {
    list,
    read: (rel) => {
      try {
        return readFileSync(join(root, rel), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

const json = (s: string | null) => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

// Times are milliseconds as strings. "0" means the tablet never set one, and
// must not reach Date as the string "0", which it reads as the year 2000.
const ms = (v: unknown) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 0 ? iso(n) : null;
  return iso(String(v));
};

export function remarkableRows(files: Files) {
  const meta = new Map<string, any>();
  for (const f of files.list) {
    const m = f.match(/^([0-9a-f-]{36})\.metadata$/i);
    if (m) {
      const data = json(files.read(f));
      if (data) meta.set(m[1], data);
    }
  }
  const path = (id: string | undefined, seen = new Set<string>()): string[] => {
    if (!id || id === 'trash' || seen.has(id)) return [];
    seen.add(id);
    const m = meta.get(id);
    return m ? [...path(m.parent, seen), m.visibleName] : [];
  };
  const inTrash = (id: string, seen = new Set<string>()): boolean => {
    const m = meta.get(id);
    if (!m || seen.has(id)) return false;
    seen.add(id);
    return m.parent === 'trash' || (!!m.parent && inTrash(m.parent, seen));
  };

  const rows = [];
  for (const [id, m] of meta) {
    if (m.type !== 'DocumentType' || m.deleted || inTrash(id)) continue;
    const content = json(files.read(`${id}.content`)) ?? {};
    const highlights: string[] = [];
    for (const f of files.list.filter((x) => x.startsWith(`${id}.highlights/`) && x.endsWith('.json'))) {
      for (const group of json(files.read(f))?.highlights ?? []) {
        const text = (Array.isArray(group) ? group : [group]).map((h: any) => h?.text).filter(Boolean).join(' ');
        if (text) highlights.push(text.trim());
      }
    }
    const tags = [...(content.tags ?? []), ...(m.tags ?? [])].map((t: any) => t?.name ?? t).filter(Boolean);
    const fileType = content.fileType || 'notebook';
    const folder = path(m.parent).join('/');
    rows.push({
      source_id: `remarkable-${id}`,
      type: 'CreateAction',
      source: 'remarkable',
      additionalType: fileType === 'notebook' ? 'Notebook' : fileType.toUpperCase(),
      name: m.visibleName || content.documentMetadata?.title || 'Untitled',
      description: [content.documentMetadata?.title, (content.documentMetadata?.authors ?? []).join(', ')].filter(Boolean).join(' · '),
      text: highlights.join('\n\n'),
      dateCreated: ms(m.createdTime) ?? ms(m.lastModified),
      endTime: ms(m.lastModified),
      object: {
        folder: folder || null,
        fileType,
        pages: content.pageCount ?? content.cPages?.pages?.length ?? null,
        keywords: [...new Set(tags)],
        highlights: highlights.length,
        pinned: m.pinned || undefined,
      },
    });
  }
  return rows;
}

function archiveFiles(archive: Archive): Files {
  // The xochitl folder may be nested inside the copy.
  const meta = archive.find(/(^|\/)[0-9a-f-]{36}\.metadata$/i)[0];
  const prefix = meta ? meta.slice(0, meta.lastIndexOf('/') + 1) : '';
  const list = archive.files.filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length));
  return {
    list,
    read: (rel) => {
      try {
        return readFileSync(archive.abs(prefix + rel), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

export const remarkable: Connector = {
  id: 'remarkable',
  displayName: 'reMarkable',
  description: 'Documents, notebooks, tags and highlights from the desktop app',
  kind: 'local',
  dbPath: 'remarkable/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],
  get localPaths() {
    return remarkableDirs();
  },

  async sync({ store, log }) {
    // The app's own container would make macOS ask on every scheduled run.
    const avoid = avoidOtherAppsData();
    const dirs = remarkableDirs();
    const dir = dirs.filter((d) => !avoid || !isOtherAppsData(d)).find((d) => existsSync(d) && statSync(d).isDirectory());
    if (!dir && avoid && dirs.some(isOtherAppsData)) {
      throw new Error(`Skipped the desktop app's folder so macOS doesn't ask on every scheduled run. ${fullDiskAccessHint()}`);
    }
    if (!dir) throw new NotOnThisMacError('reMarkable desktop app');
    return save(store, remarkableRows(folderFiles(dir)), log, true);
  },

  exportGuide: {
    url: 'https://remarkable.guide/guide/access/ssh.html',
    steps: [
      'Easiest: install the reMarkable desktop app and let it sync, then run otso sync remarkable',
      'Or copy /home/root/.local/share/remarkable/xochitl off the tablet over SSH (Settings > Help > Copyrights and licenses shows the password)',
      'Then run otso ingest remarkable <that folder>',
    ],
    filePatterns: ['xochitl*'],
  },

  async ingest({ store, log }, archive) {
    const rows = remarkableRows(archiveFiles(archive));
    if (!rows.length) throw new Error('No reMarkable documents found (expected <id>.metadata files)');
    return save(store, rows, log, false);
  },
};

function save(store: any, rows: any[], log: (m: string) => void, prune: boolean): RunStats {
  const stats: RunStats = {};
  addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
  let removed = 0;
  if (prune) {
    // Documents gone from the app (deleted or trashed) are removed.
    const keep = new Set(rows.map((r) => r.source_id));
    const stored = (store.db.query('SELECT source_id FROM events').all() as { source_id: string }[]).map((r) => r.source_id);
    removed = store.deleteKeys(EVENTS_TABLE, stored.filter((k) => !keep.has(k)));
  }
  const hl = rows.reduce((n, r) => n + (r.object.highlights ?? 0), 0);
  log(`${rows.length.toLocaleString()} documents, ${hl.toLocaleString()} highlights${removed ? `, ${removed} deleted ones removed` : ''}`);
  return stats;
}
