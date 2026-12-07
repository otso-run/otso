import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { TableDef } from '../core/chronicle.js';
import { getDeviceName } from '../core/device.js';
import { expandHome } from '../core/paths.js';
import { fromAppleTime, iso } from '../core/time.js';
import { contactRow, parseVcf } from './takeout/contacts.js';
import type { Connector, RunStats } from './types.js';
import { addStats, columnsOf, NotOnThisMacError, shortHash, withDatabaseCopy } from './util.js';

/**
 * Apple Contacts, read from the Contacts app's own databases, plus any
 * vCard (.vcf) file through `otso ingest contacts <file or folder>`.
 *
 * Contacts keeps one AddressBook-v22.abcddb per account (iCloud, Google,
 * Exchange, On My Mac) under ~/Library/Application Support/AddressBook;
 * every one is read. Contacts syncs through iCloud, so this is one shared
 * source: each Mac's sync writes the same people under the same keys.
 *
 * A person is keyed on their Contacts id with the ":ABPerson" suffix
 * dropped, which is also the X-ABUID a vCard exported from Contacts
 * carries, so the two ways in line up. Other vCards are keyed on their UID,
 * else their name and first email or phone. A person in several accounts
 * is merged into one row. People deleted in Contacts are removed.
 */

export const APPLE_CONTACTS_TABLE: TableDef = {
  name: 'contacts',
  key: 'source_id',
  columns: ['source_id', 'name', 'emails', 'phones', 'org', 'title', 'note', 'birthday', 'groups', 'urls', 'addresses', 'updated'],
};

const ROOT = '~/Library/Application Support/AddressBook';
const DB_NAME = 'AddressBook-v22.abcddb';

/** Every account's Contacts database on this Mac. */
export function addressBooks(root = expandHome(ROOT)): string[] {
  const out: string[] = [];
  const has = (dir: string) => {
    try {
      return readdirSync(dir).includes(DB_NAME);
    } catch {
      return false;
    }
  };
  if (has(root)) out.push(join(root, DB_NAME));
  try {
    for (const s of readdirSync(join(root, 'Sources'))) if (has(join(root, 'Sources', s))) out.push(join(root, 'Sources', s, DB_NAME));
  } catch {
    // no per-account folders
  }
  return out;
}

export const contactKey = (uid: string) => `contact-${shortHash(uid.replace(/:ABPerson$/i, ''))}`;

type ContactRow = NonNullable<ReturnType<typeof contactRow>>;

/** People in one AddressBook database. Columns differ a little across macOS versions. */
export function addressBookRows(db: Database, account: string): ContactRow[] {
  const rec = columnsOf(db, 'ZABCDRECORD');
  const pick = (c: string) => (rec.has(c) ? `r.${c}` : 'NULL');
  const people = db
    .query(
      `SELECT r.Z_PK AS pk, ${pick('ZUNIQUEID')} AS uid, ${pick('ZFIRSTNAME')} AS first, ${pick('ZMIDDLENAME')} AS middle,
              ${pick('ZLASTNAME')} AS last, ${pick('ZNICKNAME')} AS nick, ${pick('ZORGANIZATION')} AS org, ${pick('ZJOBTITLE')} AS title,
              ${pick('ZDEPARTMENT')} AS dept, ${pick('ZBIRTHDAY')} AS birthday, ${pick('ZMODIFICATIONDATE')} AS modified
       FROM ZABCDRECORD r
       WHERE COALESCE(${pick('ZFIRSTNAME')}, ${pick('ZLASTNAME')}, ${pick('ZORGANIZATION')}, ${pick('ZNICKNAME')}) IS NOT NULL`
    )
    .all() as any[];

  const many = (table: string, owner: string, value: string) => {
    const map = new Map<number, string[]>();
    try {
      const cols = columnsOf(db, table);
      if (!cols.has(owner) || !cols.has(value)) return map;
      for (const r of db.query(`SELECT ${owner} AS o, ${value} AS v FROM ${table} WHERE ${value} IS NOT NULL`).all() as any[]) {
        (map.get(r.o) ?? map.set(r.o, []).get(r.o)!).push(String(r.v));
      }
    } catch {
      // table missing in this version
    }
    return map;
  };
  const emails = many('ZABCDEMAILADDRESS', 'ZOWNER', 'ZADDRESS');
  const phones = many('ZABCDPHONENUMBER', 'ZOWNER', 'ZFULLNUMBER');
  const urls = many('ZABCDURLADDRESS', 'ZOWNER', 'ZURL');
  const notes = many('ZABCDNOTE', 'ZCONTACT', 'ZTEXT');
  const addresses = new Map<number, string[]>();
  try {
    const cols = columnsOf(db, 'ZABCDPOSTALADDRESS');
    const parts = ['ZSTREET', 'ZCITY', 'ZSTATE', 'ZZIPCODE', 'ZCOUNTRYNAME'].filter((c) => cols.has(c));
    if (cols.has('ZOWNER') && parts.length) {
      for (const r of db.query(`SELECT ZOWNER AS o, ${parts.join(', ')} FROM ZABCDPOSTALADDRESS`).all() as any[]) {
        const text = parts.map((p) => r[p]).filter(Boolean).join(', ');
        if (text) (addresses.get(r.o) ?? addresses.set(r.o, []).get(r.o)!).push(text);
      }
    }
  } catch {
    // no addresses table
  }

  return people.map((p) => {
    const name = [p.first, p.middle, p.last].filter(Boolean).join(' ') || p.nick || p.org;
    const bday = p.birthday != null ? fromAppleTime(p.birthday)?.slice(0, 10) ?? null : null;
    return {
      source_id: p.uid ? contactKey(p.uid) : `contact-${shortHash(account, p.pk)}`,
      name,
      emails: (emails.get(p.pk) ?? []).map((e) => e.toLowerCase()),
      phones: phones.get(p.pk) ?? [],
      org: [p.org !== name ? p.org : null, p.dept].filter(Boolean).join(', ') || null,
      title: p.title ?? null,
      note: notes.get(p.pk)?.join('\n') ?? null,
      birthday: bday,
      groups: [],
      urls: urls.get(p.pk) ?? [],
      addresses: addresses.get(p.pk) ?? [],
      updated: fromAppleTime(p.modified),
    };
  });
}

/** Merge a person found in a second account or file into the first row. */
function merge(into: Map<string, ContactRow>, row: ContactRow) {
  const prev = into.get(row.source_id);
  if (!prev) return void into.set(row.source_id, row);
  for (const k of ['emails', 'phones', 'urls', 'addresses', 'groups'] as const) {
    for (const v of row[k] as string[]) if (!(prev[k] as string[]).includes(v)) (prev[k] as string[]).push(v);
  }
  for (const k of ['org', 'title', 'note', 'birthday'] as const) if (!prev[k] && row[k]) (prev as any)[k] = row[k];
  if ((row.updated ?? '') > (prev.updated ?? '')) prev.updated = row.updated;
}

export const appleContacts: Connector = {
  id: 'contacts',
  displayName: 'Contacts',
  description: 'People in the Contacts app, and any vCard file',
  kind: 'local',
  dbPath: 'contacts/chronicle/chronicle.db',
  tables: [APPLE_CONTACTS_TABLE],
  permission: 'full-disk-access',
  get localPaths() {
    return addressBooks();
  },

  async sync({ store, log }) {
    const books = addressBooks();
    if (!books.length) throw new NotOnThisMacError('Contacts');
    const people = new Map<string, ContactRow>();
    for (const [i, path] of books.entries()) {
      for (const row of await withDatabaseCopy(path, (db) => addressBookRows(db, String(i)))) merge(people, row);
    }
    const stats: RunStats = {};
    addStats(stats, 'contacts', store.upsert(APPLE_CONTACTS_TABLE, people.values()));
    // Each Mac remembers which people its own Contacts app had, so a person
    // gone from this Mac's app is removed unless another Mac still has them.
    // Rows that came from a vCard file (not in any address book) are kept.
    const mine = `app_keys:${await getDeviceName()}`;
    const keys = (v: string | null) => (v ?? '').split(',').filter(Boolean);
    const elsewhere = new Set(
      (store.db.query("SELECT key, value FROM _otso_sync WHERE key LIKE 'app_keys:%' AND key != ?").all(mine) as { value: string }[]).flatMap((x) => keys(x.value)),
    );
    const before = keys(store.getState(mine));
    const removed = store.deleteKeys(APPLE_CONTACTS_TABLE, before.filter((k) => !people.has(k) && !elsewhere.has(k)));
    store.setState(mine, [...people.keys()].join(','));
    log(`${people.size.toLocaleString()} people in ${books.length} account${books.length === 1 ? '' : 's'}${removed ? `, ${removed} deleted ones removed` : ''}`);
    return stats;
  },

  exportGuide: {
    url: 'https://support.apple.com/guide/contacts/export-or-archive-contacts-adrbdcfd32e6/mac',
    steps: [
      'Any vCard file works: from Contacts (select people, File > Export > Export vCard), iCloud.com, Fastmail or another address book',
      'Then run otso ingest contacts <file.vcf or folder>',
    ],
    filePatterns: ['*.vcf'],
  },

  async ingest({ store, log }, archive) {
    const files = archive.find(/\.vcf$/i);
    if (!files.length) throw new Error('No .vcf files found');
    const people = new Map<string, ContactRow>();
    for (const file of files) {
      const group = file.split('/').pop()!.replace(/\.vcf$/i, '');
      for (const card of parseVcf(await archive.readText(file))) {
        const uid = card['X-ABUID']?.[0] ?? card.UID?.[0];
        const row = contactRow(uid ? { ...card, UID: [uid.replace(/:ABPerson$/i, '')] } : card, files.length > 1 ? group : '', iso(new Date()));
        if (row) merge(people, row);
      }
    }
    const stats: RunStats = {};
    addStats(stats, 'contacts', store.upsert(APPLE_CONTACTS_TABLE, people.values()));
    log(`${people.size.toLocaleString()} people from ${files.length} vCard file${files.length === 1 ? '' : 's'}`);
    return stats;
  },
};
