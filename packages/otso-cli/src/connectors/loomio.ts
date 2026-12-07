import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson, HttpError, request } from '../core/http.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Loomio discussions and polls through the User API (/api/user0) with your
 * personal API key, sent as a bearer token. The key acts with your own
 * permissions, so every group you belong to is read, not just ones you run
 * (the group export is admin-only, which is why this uses the API).
 *
 * One events row per discussion, carrying the whole thread (comments, polls,
 * votes and outcomes) as Loomio's own Markdown rendering, and one per poll.
 * A thread is fetched again only when its last activity moved on, so later
 * syncs list discussions and read just the busy ones.
 */

const PAGE = 100;

const base = (host: string) => `https://${host.replace(/^https?:\/\//, '').replace(/\/+$/, '') || 'www.loomio.com'}`;

function client(creds: { accessToken: string; host?: string }) {
  const root = `${base(creds.host ?? '')}/api/user0`;
  const headers = { Authorization: `Bearer ${creds.accessToken}` };
  return {
    root,
    get: <T = any>(path: string) => getJson<T>(`${root}${path}`, { headers }),
    async markdown(id: string | number): Promise<string> {
      const res = await request(`${root}/threads/${id}/markdown`, { headers: { ...headers, Accept: 'text/markdown, application/json' } });
      if (res.status === 404) return '';
      if (!res.ok) throw new HttpError(res.status, res.url || root, await res.text().catch(() => ''));
      const body = await res.text();
      if (/^\s*\{/.test(body)) {
        try {
          const j = JSON.parse(body);
          return String(j.markdown ?? j.text ?? j.body ?? '');
        } catch {
          // plain Markdown that happens to start with a brace
        }
      }
      return body;
    },
  };
}

/** Page through a list endpoint: offset += records returned, until meta.total. */
async function listAll(get: (path: string) => Promise<any>, path: string, key: string): Promise<{ items: any[]; users: Map<number, string>; topics: Map<number, any> }> {
  const items: any[] = [];
  const users = new Map<number, string>();
  // Discussions carry their activity time on the sideloaded topic, not on themselves.
  const topics = new Map<number, any>();
  for (let offset = 0; ; ) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await get(`${path}${sep}limit=${PAGE}&offset=${offset}`);
    const page: any[] = res?.[key] ?? [];
    for (const u of res?.users ?? []) users.set(u.id, u.name ?? u.username);
    for (const t of res?.topics ?? []) topics.set(t.id, t);
    items.push(...page);
    offset += page.length;
    const total = res?.meta?.total;
    if (!page.length || (typeof total === 'number' ? offset >= total : page.length < PAGE)) break;
  }
  return { items, users, topics };
}

/** Copy the topic's activity time (and item count) onto its discussion. */
export function withTopic(d: any, topics: Map<number, any>) {
  const t = d.topic_id != null ? topics.get(d.topic_id) : null;
  if (!t) return d;
  return { ...d, last_activity_at: d.last_activity_at ?? t.last_activity_at, items_count: d.items_count ?? t.items_count };
}

export function discussionRow(d: any, group: any, text: string, users: Map<number, string>, host: string) {
  return {
    source_id: `loomio-discussion-${d.id}`,
    type: 'CreateAction',
    source: 'loomio',
    additionalType: 'Discussion',
    name: d.title || 'Untitled discussion',
    description: d.description ?? '',
    text,
    startTime: iso(d.created_at),
    endTime: iso(d.last_activity_at ?? d.updated_at),
    actionStatus: d.closed_at ? 'closed' : 'open',
    object: {
      url: d.key ? `${base(host)}/d/${d.key}` : null,
      group: group?.full_name ?? group?.name ?? null,
      author: users.get(d.author_id) ?? null,
      items: d.items_count ?? null,
      lastActivity: d.last_activity_at ?? null,
    },
  };
}

export function pollRow(p: any, group: any, users: Map<number, string>, host: string) {
  const outcome = p.current_outcome?.statement ?? p.outcome?.statement ?? '';
  return {
    source_id: `loomio-poll-${p.id}`,
    type: 'CreateAction',
    source: 'loomio',
    additionalType: 'Poll',
    name: p.title || 'Untitled poll',
    description: p.details ?? '',
    text: [(p.poll_options ?? p.options ?? []).map((o: any) => (typeof o === 'string' ? o : o.name)).filter(Boolean).join(', '), outcome].filter(Boolean).join('\n'),
    startTime: iso(p.created_at),
    endTime: iso(p.closed_at ?? p.closing_at),
    actionStatus: p.closed_at ? 'closed' : 'open',
    object: {
      url: p.key ? `${base(host)}/p/${p.key}` : null,
      group: group?.full_name ?? group?.name ?? null,
      author: users.get(p.author_id) ?? null,
      pollType: p.poll_type ?? null,
      voters: p.voters_count ?? null,
    },
  };
}

export const loomio: Connector = {
  id: 'loomio',
  displayName: 'Loomio',
  description: 'Discussions, comments and polls in your groups',
  kind: 'api',
  dbPath: 'loomio/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://www.loomio.com/settings/api',
    instructions: [
      'In Loomio, open your user settings > API access and copy your API key.',
      'For the host, enter www.loomio.com (or your own Loomio server).',
    ],
    fields: [
      { name: 'host', label: 'Loomio host', placeholder: 'www.loomio.com' },
      { name: 'accessToken', label: 'API key', secret: true },
    ],
    async verify(creds) {
      const res = await client(creds as any).get('/groups?limit=1');
      if (!res || !Array.isArray(res.groups)) throw new Error('Loomio did not accept the key');
      return `${base(creds.host).replace(/^https:\/\//, '')} (${res.meta?.total ?? res.groups.length} groups)`;
    },
  },

  async sync({ store, credentials, full, log }) {
    const api = client(credentials as any);
    const host = credentials.host ?? '';
    const known = new Map<string, string | null>();
    if (!full) {
      for (const r of store.db.query(`SELECT source_id, endTime FROM events WHERE additionalType = 'Discussion'`).all() as any[]) {
        known.set(r.source_id, r.endTime);
      }
    }
    const { items: groups } = await listAll(api.get, '/groups', 'groups');
    const stats: RunStats = {};
    let discussions = 0;
    let fetched = 0;
    let polls = 0;

    for (const group of groups) {
      const { items: raw, users, topics } = await listAll(api.get, `/discussions?group_id=${group.id}&status=all`, 'discussions');
      for (const d of raw.map((x) => withTopic(x, topics))) {
        discussions++;
        const key = `loomio-discussion-${d.id}`;
        if (known.get(key) === iso(d.last_activity_at ?? d.updated_at)) continue;
        const text = await api.markdown(d.topic_id ?? d.id);
        fetched++;
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, [discussionRow(d, group, text, users, host)]));
      }
      try {
        const p = await listAll(api.get, `/polls?group_id=${group.id}&status=all`, 'polls');
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, p.items.map((x) => pollRow(x, group, new Map([...users, ...p.users]), host))));
        polls += p.items.length;
      } catch (err) {
        if (!(err instanceof HttpError && (err.status === 403 || err.status === 404))) throw err;
      }
    }
    log(`${groups.length} groups, ${discussions.toLocaleString()} discussions (${fetched.toLocaleString()} new or active), ${polls.toLocaleString()} polls`);
    return stats;
  },
};
