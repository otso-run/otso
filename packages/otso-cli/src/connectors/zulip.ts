import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson } from '../core/http.js';
import { fromUnixSeconds } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Zulip messages through the REST API (your email + API key, basic auth).
 *
 * Two narrows are read: every message you sent (in channels and DMs) and
 * every direct message you're in, so conversations you were part of come in
 * whole without pulling a busy organisation's entire history. Each narrow
 * keeps its own cursor (the newest message id it stored), and later syncs
 * ask only for messages after it. Messages are stored as their raw Markdown.
 */

const BATCH = 1000;

const root = (site: string) => `https://${site.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;

function client(c: { site: string; email: string; accessToken: string }) {
  const basic = Buffer.from(`${c.email}:${c.accessToken}`).toString('base64');
  return (path: string) => getJson<any>(`${root(c.site)}/api/v1${path}`, { headers: { Authorization: `Basic ${basic}` } });
}

export function zulipRow(m: any, site: string, me: string) {
  const isStream = m.type === 'stream';
  const people = Array.isArray(m.display_recipient)
    ? m.display_recipient.filter((u: any) => u.email !== me).map((u: any) => u.full_name ?? u.email)
    : [];
  const where = isStream ? `#${m.display_recipient} > ${m.subject}` : people.length ? `DM with ${people.join(', ')}` : 'DM to yourself';
  return {
    source_id: `zulip-${root(site).replace(/^https:\/\//, '')}-${m.id}`,
    type: m.sender_email === me ? 'SendAction' : 'ReceiveAction',
    source: 'zulip',
    additionalType: isStream ? 'ChannelMessage' : 'DirectMessage',
    name: where,
    text: m.content ?? '',
    startTime: fromUnixSeconds(m.timestamp),
    agent: { name: m.sender_full_name, email: m.sender_email },
    object: {
      url: `${root(site)}/#narrow/id/${m.id}`,
      channel: isStream ? m.display_recipient : null,
      topic: isStream ? m.subject : null,
      participants: people,
    },
  };
}

export const zulip: Connector = {
  id: 'zulip',
  displayName: 'Zulip',
  description: 'Messages you sent and your direct messages',
  kind: 'api',
  dbPath: 'zulip/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://zulip.com/api/api-keys',
    instructions: [
      'In Zulip, open Settings > Account & privacy > API key, enter your password and copy the key.',
      'The organisation URL is the address you open Zulip at, e.g. example.zulipchat.com.',
    ],
    fields: [
      { name: 'site', label: 'Organisation URL', placeholder: 'example.zulipchat.com' },
      { name: 'email', label: 'Your Zulip email' },
      { name: 'accessToken', label: 'API key', secret: true },
    ],
    async verify(creds) {
      const me = await client(creds as any)('/users/me');
      if (me?.result !== 'success') throw new Error(`Zulip did not accept the key${me?.msg ? `: ${me.msg}` : ''}`);
      return `${me.full_name ?? me.email} on ${root(creds.site).replace(/^https:\/\//, '')}`;
    },
  },

  async sync({ store, credentials, full, log }) {
    const get = client(credentials as any);
    const me: string = credentials.email;
    const narrows: [string, unknown[]][] = [
      ['sent', [{ operator: 'sender', operand: me }]],
      ['dm', [{ operator: 'is', operand: 'dm' }]],
    ];
    const stats: RunStats = {};
    let total = 0;
    for (const [name, narrow] of narrows) {
      const cursorKey = `newest_${name}`;
      let anchor: string = (!full && store.getState(cursorKey)) || 'oldest';
      for (;;) {
        const p = new URLSearchParams({
          anchor,
          num_before: '0',
          num_after: String(BATCH),
          include_anchor: anchor === 'oldest' ? 'true' : 'false',
          apply_markdown: 'false',
          narrow: JSON.stringify(narrow),
        });
        const res = await get(`/messages?${p}`);
        const messages: any[] = res?.messages ?? [];
        addStats(stats, 'events', store.upsert(EVENTS_TABLE, messages.map((m) => zulipRow(m, credentials.site, me))));
        total += messages.length;
        if (messages.length) {
          anchor = String(messages[messages.length - 1].id);
          store.setState(cursorKey, anchor);
        }
        if (res?.found_newest || !messages.length) break;
      }
    }
    log(`${total.toLocaleString()} messages${full ? '' : ' new since the last sync'}`);
    return stats;
  },
};
