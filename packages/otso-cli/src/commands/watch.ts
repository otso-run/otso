import { account } from '../connectors/atproto/index.js';
import { applyEvents, JETSTREAM, parseEvent, subscribeUrl, type CommitEvent } from '../connectors/atproto/jetstream.js';
import { fetchBlobs } from '../connectors/atproto/store.js';
import type { RunStats } from '../connectors/types.js';
import { loadCredentials } from '../core/credentials.js';
import { SourceBusyError } from '../core/lock.js';
import { formatStats, runSync, withSourceStore } from '../core/runner.js';

/**
 * otso watch atproto: keep the atproto source current as you post.
 *
 * It first runs a normal sync (a no-op when nothing changed), then follows
 * your commits on Jetstream and writes them every --interval seconds. Where
 * the stream left off is saved, so a restart within a day replays what it
 * missed; after longer, the opening sync's revision check catches up from
 * the repo itself. Stop it with Ctrl-C (it writes what it has first).
 */

const CURSOR = 'jetstream_cursor';
const CURSOR_AT = 'jetstream_cursor_at';
const REPLAY_MS = 24 * 3600 * 1000;

const time = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const say = (m: string) => console.log(`${time()}  ${m}`);

export async function watchCommand(source: string, opts: { interval?: string }) {
  if (source !== 'atproto') throw new Error(`Only atproto can be watched so far (got "${source}")`);
  const credentials = await loadCredentials('atproto');
  if (!credentials) throw new Error('Not connected to AT Protocol yet. Run: otso auth atproto');
  const intervalMs = Math.max(5, Number(opts.interval ?? 60)) * 1000;
  const acct = await account(credentials);

  const startedUs = Date.now() * 1000;
  say(`Catching up @${acct.handle}…`);
  const first = await runSync('atproto', { log: (m) => say(m) });
  say(formatStats(first.stats));

  // Resume where the last watch stopped if that's recent enough to replay.
  let cursor: number | undefined = await withSourceStore('atproto', async (store) => {
    const saved = Number(store.getState(CURSOR));
    const at = Date.parse(store.getState(CURSOR_AT) ?? '');
    return saved && Date.now() - at < REPLAY_MS ? saved : undefined;
  }).catch(() => undefined);
  cursor ??= startedUs;

  let buffer: CommitEvent[] = [];
  let flushing = false;
  const flush = async () => {
    if (flushing || !buffer.length) return;
    flushing = true;
    const batch = buffer;
    buffer = [];
    try {
      const stats: RunStats = {};
      await withSourceStore('atproto', async (store, ctx) => {
        const uris = applyEvents(store, acct.did, batch, stats);
        await fetchBlobs(store, { did: acct.did, pds: acct.pds, sourceDir: ctx.sourceDir, full: false, onlyUris: uris, log: say }, stats);
        if (cursor !== undefined) {
          store.setState(CURSOR, String(cursor));
          store.setState(CURSOR_AT, new Date().toISOString());
        }
      });
      const kinds = batch.reduce<Record<string, number>>((m, e) => ((m[e.operation] = (m[e.operation] ?? 0) + 1), m), {});
      say(`${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')}: ${formatStats(stats)}`);
    } catch (err) {
      buffer = [...batch, ...buffer]; // try again next interval
      say(err instanceof SourceBusyError ? `Waiting: ${err.message}` : `Write failed, will retry: ${err instanceof Error ? err.message : err}`);
    } finally {
      flushing = false;
    }
  };

  let ws: WebSocket | undefined;
  let backoff = 1000;
  let stopping = false;
  const connect = () => {
    const url = subscribeUrl(acct.did, cursor);
    ws = new WebSocket(url, url.includes('/xrpc/') ? ['xrpc.v1.json'] : undefined);
    ws.onopen = () => {
      backoff = 1000;
      say(`Following ${new URL(JETSTREAM).host} for new records (Ctrl-C to stop)`);
    };
    ws.onmessage = (msg) => {
      let data: any;
      try {
        data = JSON.parse(typeof msg.data === 'string' ? msg.data : new TextDecoder().decode(msg.data as ArrayBuffer));
      } catch {
        return;
      }
      const e = parseEvent(data);
      if (!e || e.did !== acct.did) return;
      buffer.push(e);
      if (e.cursor !== undefined) cursor = e.cursor;
    };
    ws.onclose = () => {
      if (stopping) return;
      say(`Stream closed; reconnecting in ${Math.round(backoff / 1000)}s`);
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    };
    ws.onerror = () => {};
  };
  connect();
  const timer = setInterval(flush, intervalMs);

  await new Promise<void>((done) => {
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      clearInterval(timer);
      ws?.close();
      while (flushing) await new Promise((r) => setTimeout(r, 100));
      await flush();
      say('Stopped');
      done();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
}
