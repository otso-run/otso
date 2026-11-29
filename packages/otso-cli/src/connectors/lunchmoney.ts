import { EVENTS_TABLE } from '../core/chronicle.js';
import { getJson } from '../core/http.js';
import { iso } from '../core/time.js';
import type { Connector, RunStats } from './types.js';
import { addStats } from './util.js';

/**
 * Lunch Money transactions through its v1 API with an access token.
 *
 * The first sync reads every transaction since 2000. Later syncs re-read
 * the last 60 days, since that's where pending transactions clear and
 * categories, notes and splits get edited, and drop any transaction in that
 * window that Lunch Money no longer has.
 */

const API = 'https://dev.lunchmoney.app/v1';
const PAGE = 1000;
const FIRST_DAY = '2000-01-01';
const REVISIT_DAYS = 60;
const CURSOR = 'last_day';

const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
const day = (d: Date) => d.toISOString().slice(0, 10);

export function lunchMoneyRow(t: any, categories: Map<number, string>) {
  const amount = Number(t.amount);
  const currency = String(t.currency ?? '').toUpperCase();
  const category = t.category_name ?? categories.get(t.category_id) ?? null;
  const account = t.asset_display_name ?? t.asset_name ?? t.plaid_account_display_name ?? t.plaid_account_name ?? t.account_display_name ?? null;
  const payee = t.payee || t.original_name || 'Transaction';
  return {
    source_id: `lunchmoney-${t.id}`,
    type: t.is_income || amount < 0 ? 'ReceiveAction' : 'PayAction',
    source: 'lunchmoney',
    additionalType: 'Transaction',
    name: payee,
    description: [category, t.notes].filter(Boolean).join(' · '),
    // Dates are the transaction's local day; noon UTC keeps them on that day everywhere.
    startTime: t.date ? `${t.date}T12:00:00Z` : null,
    endTime: iso(t.updated_at),
    actionStatus: t.status ?? null,
    object: {
      amount: Number.isFinite(amount) ? amount : t.amount,
      currency,
      category,
      account,
      notes: t.notes || undefined,
      original: t.original_name && t.original_name !== payee ? t.original_name : undefined,
      tags: (t.tags ?? []).map((x: any) => x?.name ?? x).filter(Boolean),
      excluded: t.exclude_from_totals || undefined,
      recurring: t.recurring_payee || undefined,
      group: t.is_group || undefined,
    },
  };
}

export const lunchMoney: Connector = {
  id: 'lunchmoney',
  displayName: 'Lunch Money',
  description: 'Transactions with categories, tags and notes',
  kind: 'api',
  dbPath: 'lunchmoney/chronicle/chronicle.db',
  tables: [EVENTS_TABLE],

  auth: {
    setupUrl: 'https://my.lunchmoney.app/developers',
    instructions: ['Open my.lunchmoney.app/developers and click "Request new access token" (any label), then copy it.'],
    fields: [{ name: 'accessToken', label: 'Access token', secret: true }],
    async verify(creds) {
      const me = await getJson<any>(`${API}/me`, auth(creds.accessToken));
      if (!me?.user_id && !me?.user_name) throw new Error('Lunch Money did not accept the token');
      return me.budget_name || me.user_name || 'Lunch Money';
    },
  },

  async sync({ store, credentials, full, log }) {
    const token = credentials.accessToken;
    const last = full ? null : store.getState(CURSOR);
    const start = last ? day(new Date(Date.parse(last) - REVISIT_DAYS * 86400_000)) : FIRST_DAY;
    const end = day(new Date(Date.now() + 86400_000));
    const cats = await getJson<any>(`${API}/categories`, auth(token)).catch(() => null);
    const categories = new Map<number, string>((cats?.categories ?? []).map((c: any) => [c.id, c.name]));

    const stats: RunStats = {};
    const seen: string[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const p = new URLSearchParams({ start_date: start, end_date: end, limit: String(PAGE), offset: String(offset) });
      const res = await getJson<any>(`${API}/transactions?${p}`, auth(token));
      const list: any[] = res?.transactions ?? [];
      const rows = list.map((t) => lunchMoneyRow(t, categories));
      seen.push(...rows.map((r) => r.source_id));
      addStats(stats, 'events', store.upsert(EVENTS_TABLE, rows));
      if (!res?.has_more && list.length < PAGE) break;
      if (!list.length) break;
    }

    // Anything in the window Lunch Money didn't return was deleted there.
    const inWindow = (store.db.query(`SELECT source_id FROM events WHERE startTime >= ?`).all(`${start}T00:00:00Z`) as { source_id: string }[]).map((r) => r.source_id);
    const keep = new Set(seen);
    const removed = store.deleteKeys(EVENTS_TABLE, inWindow.filter((k) => !keep.has(k)));
    store.setState(CURSOR, day(new Date()));
    log(`${seen.length.toLocaleString()} transactions since ${start}${removed ? `, ${removed} deleted ones removed` : ''}`);
    return stats;
  },
};
