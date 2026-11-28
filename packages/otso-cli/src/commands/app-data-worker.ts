/**
 * Reads what the app shows (every source's status, from databases that are
 * usually on a network share) off the main thread, so the terminal app keeps
 * answering keys while the share is slow. See loadAppDataInWorker in app.tsx.
 */
import { loadAppData } from './app.js';
import { busySources } from './cli.js';

declare const self: Worker;

self.onmessage = async () => {
  try {
    postMessage({ ok: true, data: await loadAppData(busySources) });
  } catch (err) {
    postMessage({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
