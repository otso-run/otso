import type { Handle } from '@sveltejs/kit';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const gzipAsync = promisify(gzip);

// API responses are JSON with a lot of repetition (a page of results, the
// timeline, coverage), and neither the dev server nor the built one compresses
// them. That costs nothing on the same machine but adds up on a phone or a
// remote connection.
const MIN_BYTES = 1024;

export const handle: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);

  if (!event.url.pathname.startsWith('/api/')) return response;
  if (response.headers.has('content-encoding')) return response;
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return response;
  if (!/\bgzip\b/.test(event.request.headers.get('accept-encoding') ?? '')) return response;

  const body = new Uint8Array(await response.arrayBuffer());
  const headers = new Headers(response.headers);
  headers.append('vary', 'Accept-Encoding');
  if (body.length < MIN_BYTES) {
    return new Response(body, { status: response.status, statusText: response.statusText, headers });
  }

  // Level 4 is most of the saving for a fraction of the time of the default
  const compressed = await gzipAsync(body, { level: 4 });
  headers.set('content-encoding', 'gzip');
  headers.set('content-length', String(compressed.length));
  return new Response(new Uint8Array(compressed), { status: response.status, statusText: response.statusText, headers });
};
