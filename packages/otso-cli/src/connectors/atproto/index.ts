import { mkdirSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getJson, HttpError, request } from '../../core/http.js';
import { readSettings } from '../../core/paths.js';
import type { Connector, RunStats } from '../types.js';
import { resolveIdentity, type Identity } from '../bluesky.js';
import { BACKLINKS_TABLE, syncBacklinks } from './backlinks.js';
import { readRepo } from './repo.js';
import { BLOBS_TABLE, RECORDS_TABLE, atUri, fetchBlobs, markDeleted, upsertRecords } from './store.js';

/**
 * AT Protocol: a whole account repository, every collection, not only
 * Bluesky's. Whatever apps you use on atproto (Bluesky, Tangled, Leaflet,
 * WhiteWind, Smoke Signal, standard.site, …) write records into one repo on
 * your PDS, and the PDS hands the repo out publicly as a CAR file
 * (com.atproto.sync.getRepo), so no sign-in is needed, only your handle.
 *
 * A sync asks the PDS for the latest commit and does nothing more when the
 * revision hasn't moved. Otherwise it downloads the repo, keeps the CAR and
 * the DID document in <source>/repo/, and stores every record (see store.ts).
 * Then it downloads blobs that aren't stored yet, and, if turned on,
 * collects other people's replies, quotes, likes and reposts from
 * Constellation (see backlinks.ts).
 *
 * `otso watch atproto` keeps it current between syncs from Jetstream.
 */

export interface AtprotoAccount extends Identity {}

const state = {
  rev: 'repo_rev',
  commit: 'repo_commit',
};

export async function account(credentials: Record<string, string>): Promise<AtprotoAccount> {
  try {
    // The DID saved at auth, not the handle: a handle can move to another
    // account, and syncing that account would mark all of yours deleted.
    return await resolveIdentity(credentials.did || credentials.handle);
  } catch (err) {
    // The PDS rarely moves; if resolution is down, use what auth saved.
    if (credentials.did && credentials.pds) return { did: credentials.did, pds: credentials.pds, handle: credentials.handle ?? credentials.did };
    throw err;
  }
}

export function backlinksEnabled(): boolean {
  return readSettings().atprotoBacklinks === true;
}

export async function latestRev(acct: AtprotoAccount): Promise<{ rev: string; cid: string }> {
  return getJson(`${acct.pds}/xrpc/com.atproto.sync.getLatestCommit?did=${encodeURIComponent(acct.did)}`);
}

/** Download the repo CAR, keep it, and store every record. */
async function importRepo(ctx: Parameters<NonNullable<Connector['sync']>>[0], acct: AtprotoAccount, stats: RunStats) {
  const { store, sourceDir, log } = ctx;
  const res = await request(`${acct.pds}/xrpc/com.atproto.sync.getRepo?did=${encodeURIComponent(acct.did)}`, {
    headers: { Accept: 'application/vnd.ipld.car' },
  });
  if (!res.ok) throw new HttpError(res.status, res.url || acct.pds, await res.text().catch(() => ''));
  const car = new Uint8Array(await res.arrayBuffer());
  const repo = readRepo(car);
  if (repo.commit.did !== acct.did) throw new Error(`The PDS returned the repo for ${repo.commit.did}, not ${acct.did}`);

  // Keep the raw export and the identity it was fetched under: the CAR is
  // the archive, and its signature can only be checked against this key.
  const dir = join(sourceDir, 'repo');
  mkdirSync(dir, { recursive: true });
  await writeFile(join(dir, 'repo.car.part'), car);
  await rename(join(dir, 'repo.car.part'), join(dir, 'repo.car'));
  const didDoc = await getJson<any>(
    acct.did.startsWith('did:web:') ? `https://${acct.did.slice(8)}/.well-known/did.json` : `https://plc.directory/${acct.did}`
  ).catch(() => null);
  if (didDoc) await writeFile(join(dir, 'identity.json'), JSON.stringify(didDoc, null, 2));

  const now = new Date().toISOString();
  upsertRecords(
    store,
    repo.records.map((r) => ({ did: acct.did, ...r })),
    stats,
    now
  );
  const keep = new Set(repo.records.map((r) => atUri(acct.did, r.collection, r.rkey)));
  const gone = repo.missing ? 0 : markDeleted(store, { keep }, now);
  if (repo.missing) log(`The export left out ${repo.missing} record(s); kept everything already stored`);

  const collections = new Map<string, number>();
  for (const r of repo.records) collections.set(r.collection, (collections.get(r.collection) ?? 0) + 1);
  log(
    `${repo.records.length.toLocaleString()} records in ${collections.size} collections (${(car.length / 1e6).toFixed(1)} MB)` +
      (gone ? `, ${gone} deleted since the last sync` : '')
  );
  store.setState(state.rev, repo.commit.rev);
  store.setState(state.commit, repo.commit.cid);
}

export const atproto: Connector = {
  id: 'atproto',
  displayName: 'AT Protocol',
  description: 'Your whole atproto repo (Bluesky and every other app), its blobs, and optionally replies and likes from others',
  kind: 'api',
  dbPath: 'atproto/chronicle/chronicle.db',
  tables: [RECORDS_TABLE, BLOBS_TABLE, BACKLINKS_TABLE],

  auth: {
    setupUrl: 'https://atproto.com/guides/data-repos',
    instructions: [
      'Your repository is public, so there is nothing to sign in to: just give your handle (or DID).',
      'For replies, quotes and likes from other people too: otso config set atproto-backlinks on',
    ],
    fields: [{ name: 'handle', label: 'Handle or DID', placeholder: 'you.example.com' }],
    async verify(creds) {
      const id = await resolveIdentity(creds.handle);
      const head = await latestRev(id).catch(() => null);
      if (!head?.rev) throw new Error(`${id.pds} did not return a repo for ${id.did}`);
      creds.did = id.did;
      creds.pds = id.pds;
      return `@${id.handle}`;
    },
  },

  async sync(ctx) {
    const { store, credentials, full, log, sourceDir } = ctx;
    const acct = await account(credentials);
    const stats: RunStats = {};

    const head = await latestRev(acct);
    if (full || head.rev !== store.getState(state.rev)) {
      await importRepo(ctx, acct, stats);
    } else {
      log(`Repo unchanged since revision ${head.rev}`);
    }

    const blobs = await fetchBlobs(store, { did: acct.did, pds: acct.pds, sourceDir, full, log }, stats);
    if (blobs.fetched) log(`${blobs.fetched} new blob${blobs.fetched === 1 ? '' : 's'}`);

    if (backlinksEnabled()) {
      const n = await syncBacklinks(store, { did: acct.did, full, log }, stats);
      log(n ? `${n.toLocaleString()} links from other accounts checked` : 'No new records to check for backlinks');
    }
    return stats;
  },
};
