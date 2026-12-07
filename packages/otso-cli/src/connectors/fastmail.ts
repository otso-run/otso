import { getJson, HttpError } from '../core/http.js';
import { iso } from '../core/time.js';
import { MAIL_TABLE, mailKey } from './gmail.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Fastmail mail over JMAP (RFC 8620/8621) with an API token.
 *
 * The first sync pages through every message oldest first and remembers
 * JMAP's Email state from before it started. Later syncs ask Email/changes
 * for what was created, updated or destroyed since that state, so a run
 * after the first one only fetches the handful of messages that changed and
 * removes deleted ones. If the server can no longer work out the changes
 * (the state is too old), the next run starts over.
 *
 * Rows use the same columns as Gmail's messages table; mailbox names go in
 * labels, and the Junk mailbox is labelled Spam so search leaves it out.
 * Only the plain-text body is kept, capped at 32 KB, like Gmail.
 */

const SESSION_URL = 'https://api.fastmail.com/jmap/session';
const USING = ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'];
const MAIL_CAP = 'urn:ietf:params:jmap:mail';
const PAGE = 500;
const MAX_BODY = 32 * 1024;
const STATE = 'email_state';

const PROPERTIES = ['id', 'threadId', 'mailboxIds', 'messageId', 'from', 'to', 'cc', 'subject', 'receivedAt', 'sentAt', 'textBody', 'bodyValues', 'attachments', 'keywords'];

interface Session {
  apiUrl: string;
  accountId: string;
  username: string;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function session(token: string): Promise<Session> {
  const s = await getJson<any>(SESSION_URL, { headers: auth(token) });
  const accountId = s?.primaryAccounts?.[MAIL_CAP];
  if (!s?.apiUrl || !accountId) throw new Error('Fastmail did not offer a mail account for this token (it needs Email read access)');
  return { apiUrl: s.apiUrl, accountId, username: s.username };
}

export class JmapError extends Error {
  constructor(readonly type: string, description?: string) {
    super(`JMAP ${type}${description ? `: ${description}` : ''}`);
  }
}

/** One JMAP request; returns each method's result by its call id. */
async function call(s: Session, token: string, calls: [string, Record<string, unknown>, string][]): Promise<Record<string, any>> {
  const res = await getJson<any>(s.apiUrl, {
    method: 'POST',
    headers: { ...auth(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ using: USING, methodCalls: calls }),
  });
  const out: Record<string, any> = {};
  for (const [name, result, id] of res?.methodResponses ?? []) {
    if (name === 'error') throw new JmapError(result?.type ?? 'error', result?.description);
    out[id] = result;
  }
  return out;
}

const addresses = (list: any[] | null | undefined) =>
  (list ?? []).map((a) => (a?.name ? `${a.name} <${a.email}>` : a?.email)).filter(Boolean).join(', ');

export function fastmailRow(e: any, mailboxes: Map<string, { name: string; role: string | null }>) {
  const boxes = Object.keys(e.mailboxIds ?? {}).map((id) => mailboxes.get(id)).filter(Boolean) as { name: string; role: string | null }[];
  const labels = boxes.map((b) => (b.role === 'junk' ? 'Spam' : b.name));
  if (e.keywords?.$flagged) labels.push('Flagged');
  const body = (e.textBody ?? [])
    .map((p: any) => e.bodyValues?.[p.partId]?.value ?? '')
    .join('\n')
    .slice(0, MAX_BODY);
  const messageId: string | undefined = e.messageId?.[0];
  const date = iso(e.receivedAt ?? e.sentAt);
  const sender = addresses(e.from);
  return {
    source_id: mailKey(messageId ?? `fastmail-${e.id}`, date, sender, e.subject ?? ''),
    message_id: messageId ?? null,
    thread_id: e.threadId ?? null,
    subject: e.subject ?? '',
    sender,
    recipients: addresses(e.to),
    cc: addresses(e.cc),
    date,
    labels: labels.join(','),
    body,
    attachments: e.attachments?.length ? e.attachments.map((a: any) => a.name).filter(Boolean) : null,
    mailbox: boxes.find((b) => b.role === 'inbox')?.name ?? boxes[0]?.name ?? null,
  };
}

async function mailboxNames(s: Session, token: string) {
  const r = await call(s, token, [['Mailbox/get', { accountId: s.accountId, ids: null, properties: ['name', 'role'] }, 'm']]);
  return new Map<string, { name: string; role: string | null }>((r.m?.list ?? []).map((m: any) => [m.id, { name: m.name, role: m.role ?? null }]));
}

const getArgs = (accountId: string) => ({
  accountId,
  properties: PROPERTIES,
  fetchTextBodyValues: true,
  maxBodyValueBytes: MAX_BODY,
});

/** Source keys of stored rows by JMAP id, so destroyed ids can be removed. */
const ID_TABLE = { name: 'fastmail_ids', key: 'jmap_id', columns: ['jmap_id', 'source_id'] };

export const fastmail: Connector = {
  id: 'fastmail',
  displayName: 'Fastmail',
  description: 'Mail over JMAP',
  kind: 'api',
  dbPath: 'fastmail/chronicle/chronicle.db',
  tables: [MAIL_TABLE, ID_TABLE],

  auth: {
    setupUrl: 'https://app.fastmail.com/settings/security/tokens',
    instructions: [
      'Open Fastmail Settings > Privacy & Security > API tokens and click "New API token".',
      'Give it read-only access to Email (nothing else is needed), then copy the token.',
    ],
    fields: [{ name: 'accessToken', label: 'API token', secret: true }],
    async verify(creds) {
      const s = await session(creds.accessToken);
      return s.username || 'Fastmail';
    },
  },

  async sync({ store, credentials, full, log }) {
    const token = credentials.accessToken;
    const s = await session(token);
    const mailboxes = await mailboxNames(s, token);
    const stats: RunStats = {};
    const save = (list: any[]) => {
      const rows = list.map((e) => fastmailRow(e, mailboxes));
      addStats(stats, 'messages', store.upsert(MAIL_TABLE, rows));
      store.upsert(ID_TABLE, list.map((e, i) => ({ jmap_id: e.id, source_id: rows[i].source_id })));
    };

    let since = full ? null : store.getState(STATE);
    if (since) {
      try {
        let changed = 0;
        let removed = 0;
        for (;;) {
          const r = await call(s, token, [
            ['Email/changes', { accountId: s.accountId, sinceState: since, maxChanges: PAGE }, 'c'],
            ['Email/get', { ...getArgs(s.accountId), '#ids': { resultOf: 'c', name: 'Email/changes', path: '/created' } }, 'g1'],
            ['Email/get', { ...getArgs(s.accountId), '#ids': { resultOf: 'c', name: 'Email/changes', path: '/updated' } }, 'g2'],
          ]);
          const list = [...(r.g1?.list ?? []), ...(r.g2?.list ?? [])];
          save(list);
          changed += list.length;
          const destroyed: string[] = r.c?.destroyed ?? [];
          if (destroyed.length) {
            const marks = destroyed.map(() => '?').join(',');
            const keys = (store.db.query(`SELECT source_id FROM fastmail_ids WHERE jmap_id IN (${marks})`).all(...destroyed) as { source_id: string }[]).map((x) => x.source_id);
            removed += store.deleteKeys(MAIL_TABLE, keys);
            store.deleteKeys(ID_TABLE, destroyed);
          }
          since = r.c.newState;
          store.setState(STATE, since!);
          if (!r.c.hasMoreChanges) break;
        }
        log(`${changed.toLocaleString()} messages new or changed${removed ? `, ${removed.toLocaleString()} deleted ones removed` : ''}`);
        return stats;
      } catch (err) {
        if (!(err instanceof JmapError && err.type === 'cannotCalculateChanges')) throw err;
        log('Fastmail can no longer list changes since the last sync; reading every message again');
      }
    }

    // Full pass, oldest first. The state from before the first page means
    // anything that changes while we page is picked up by the next sync.
    let state: string | null = null;
    let total = 0;
    const seen = new Set<string>();
    for (let position = 0; ; position += PAGE) {
      const r = await call(s, token, [
        ['Email/query', { accountId: s.accountId, sort: [{ property: 'receivedAt', isAscending: true }], position, limit: PAGE, calculateTotal: true }, 'q'],
        ['Email/get', { ...getArgs(s.accountId), '#ids': { resultOf: 'q', name: 'Email/query', path: '/ids' } }, 'g'],
      ]);
      state ??= r.g?.state ?? null;
      const list = r.g?.list ?? [];
      save(list);
      for (const m of list) seen.add(m.id);
      total += list.length;
      if (position % (PAGE * 10) === 0 && position) log(`${total.toLocaleString()} of ${(r.q?.total ?? 0).toLocaleString()} messages`);
      if ((r.q?.ids ?? []).length < PAGE) break;
    }
    // Anything stored that the full pass didn't see was deleted while no
    // change list was available (or before it ran out), so drop it too.
    // Paging by position can skip a message if mail is deleted mid-scan, so
    // ask the server about each unseen id and only drop the ones it no longer has.
    const unseen = (store.db.query('SELECT jmap_id, source_id FROM fastmail_ids').all() as { jmap_id: string; source_id: string }[]).filter((x) => !seen.has(x.jmap_id));
    const gone: typeof unseen = [];
    for (let i = 0; i < unseen.length; i += PAGE) {
      const batch = unseen.slice(i, i + PAGE);
      const r = await call(s, token, [['Email/get', { accountId: s.accountId, ids: batch.map((x) => x.jmap_id), properties: ['id'] }, 'v']]);
      const missing = new Set<string>(r.v?.notFound ?? []);
      gone.push(...batch.filter((x) => missing.has(x.jmap_id)));
    }
    const dropped = gone.length ? store.deleteKeys(MAIL_TABLE, gone.map((x) => x.source_id)) : 0;
    if (gone.length) store.deleteKeys(ID_TABLE, gone.map((x) => x.jmap_id));
    if (state) store.setState(STATE, state);
    log(`${total.toLocaleString()} messages${dropped ? `, ${dropped.toLocaleString()} deleted ones removed` : ''}`);
    return stats;
  },
};

export { HttpError };
