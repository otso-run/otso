import { test, expect } from '@playwright/test';
import { createHash, randomBytes } from 'crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

// The Otso API (/api/v1), as the apps use it. Needs the synthetic index and a
// config folder the test can write a token into, shared with the server:
//   node scripts/seed-synthetic.cjs /tmp/otso-demo
//   OTSO_DATA_DIR=/tmp/otso-demo OTSO_SOURCES_DIR=/tmp/otso-demo/sources \
//   OTSO_CONFIG_DIR=/tmp/otso-demo/config npx playwright test api-v1 --project chromium
const configDir = process.env.OTSO_CONFIG_DIR;
test.skip(!configDir, 'Set OTSO_CONFIG_DIR for the server and the test');

function addToken(scopes: string[]): string {
  const token = `otso_${randomBytes(32).toString('base64url')}`;
  const hash = createHash('sha256').update(token).digest('hex');
  const file = join(configDir!, 'api-tokens.json');
  mkdirSync(configDir!, { recursive: true });
  let tokens: unknown[] = [];
  try {
    tokens = JSON.parse(readFileSync(file, 'utf8')).tokens;
  } catch {
    // first token
  }
  tokens.push({ id: hash.slice(0, 8), name: 'test', hash, scopes, created: new Date().toISOString() });
  writeFileSync(file, JSON.stringify({ tokens }));
  return token;
}

test.describe('Otso API v1', () => {
  // One worker: the tokens file and the archived list are shared, so parallel workers would overwrite each other.
  test.describe.configure({ mode: 'serial' });
  let all: string;
  let readOnly: string;
  test.beforeAll(() => {
    all = addToken(['read', 'archive', 'capture', 'sync']);
    readOnly = addToken(['read']);
  });
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  test('discovery needs no token and points at v1', async ({ request }) => {
    const body = await (await request.get('/.well-known/otso')).json();
    expect(body.otso.api).toMatch(/\/api\/v1$/);
    expect(body.otso.versions).toContain(1);
  });

  test('every other route needs a valid token', async ({ request }) => {
    for (const path of ['/api/v1', '/api/v1/search?q=a', '/api/v1/sources', '/api/v1/on-this-day']) {
      expect((await request.get(path)).status()).toBe(401);
      expect((await request.get(path, { headers: auth('otso_wrong') })).status()).toBe(401);
    }
  });

  test('describes itself and the token', async ({ request }) => {
    const body = await (await request.get('/api/v1', { headers: auth(readOnly) })).json();
    expect(body.version).toBe(1);
    expect(body.features).toContain('search');
    expect(body.token.scopes).toEqual(['read']);
  });

  test('searches and pages', async ({ request }) => {
    const first = await (await request.get('/api/v1/search?q=sourdough&limit=5', { headers: auth(readOnly) })).json();
    expect(first.results).toHaveLength(5);
    expect(first.results[0]).toMatchObject({ id: expect.any(Number), source: expect.any(String), type: expect.any(String) });
    expect(first.nextOffset).toBe(5);
    for (const r of first.results) expect(r.snippet.replace(/<\/?mark>/g, '')).not.toMatch(/[<>]/);
    const second = await (await request.get('/api/v1/search?q=sourdough&limit=5&offset=5', { headers: auth(readOnly) })).json();
    expect(second.results[0].id).not.toBe(first.results[0].id);
    const doc = await (await request.get(`/api/v1/documents/${first.results[0].id}`, { headers: auth(readOnly) })).json();
    expect(doc.id).toBe(first.results[0].id);
    expect(typeof doc.content).toBe('string');
  });

  test('rejects bad parameters', async ({ request }) => {
    expect((await request.get('/api/v1/search?q=a&limit=0', { headers: auth(readOnly) })).status()).toBe(400);
    expect((await request.get('/api/v1/on-this-day?date=29-11-2026', { headers: auth(readOnly) })).status()).toBe(400);
    expect((await request.get('/api/v1/documents/abc', { headers: auth(readOnly) })).status()).toBe(400);
  });

  test('on this day lists earlier years in order', async ({ request }) => {
    const body = await (await request.get('/api/v1/on-this-day?date=2026-06-15&tzOffset=-300', { headers: auth(readOnly) })).json();
    const years = body.years.map((y: { year: number }) => y.year);
    expect(years).toEqual([...years].sort((a, b) => a - b));
    expect(years.every((y: number) => y < 2026)).toBe(true);
  });

  test('a day gives its first or its last records, in order', async ({ request }) => {
    const { results } = await (await request.get('/api/v1/search?q=a&limit=1', { headers: auth(readOnly) })).json();
    const date = String(results[0].date).slice(0, 10);
    const day = (q: string) => request.get(`/api/v1/day?date=${date}&tzOffset=0${q}`, { headers: auth(readOnly) }).then((r) => r.json());
    const whole = await day('&limit=2000');
    const ids = (d: { entries: { id: string }[] }) => d.entries.map((e) => e.id);
    expect(ids(await day('&limit=2'))).toEqual(ids(whole).slice(0, 2));
    expect(ids(await day('&limit=2&latest=1'))).toEqual(ids(whole).slice(-2));
    expect(ids(await day('&limit=2&offset=1'))).toEqual(ids(whole).slice(1, 3));
    // The day's own edges: a 25-hour day takes in the hour after a fixed 24.
    const midnight = Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);
    const long = await day(`&limit=2000&start=${midnight}&end=${midnight + 25 * 3600}`);
    expect(long.total).toBeGreaterThanOrEqual(whole.total);
    expect((await request.get(`/api/v1/day?date=${date}&start=${midnight}&end=${midnight + 3600}`, { headers: auth(readOnly) })).status()).toBe(400);
    expect((await day('&limit=2&latest=1')).total).toBe(whole.total);
    const middle = whole.entries[Math.floor(whole.entries.length / 2)];
    const at = Math.floor(new Date(middle.date).getTime() / 1000);
    const near = await day(`&limit=4&around=${at}`);
    const secs = (e: { date: string }) => Math.floor(new Date(e.date).getTime() / 1000);
    expect(near.entries.some((e: { date: string }) => secs(e) === at)).toBe(true);
    expect(ids(near)).toEqual(ids(whole).filter((id: string) => ids(near).includes(id)));
  });

  test('archives with the archive scope only', async ({ request }) => {
    const { sources } = await (await request.get('/api/v1/sources', { headers: auth(readOnly) })).json();
    const name = sources[0].name;
    expect(typeof sources[0].label).toBe('string');
    expect(typeof sources[0].category).toBe('string');
    const denied = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(readOnly), data: { archived: true } });
    expect(denied.status()).toBe(403);
    const on = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(all), data: { archived: true } });
    expect(await on.json()).toEqual({ name, archived: true });
    const off = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(all), data: { archived: false } });
    expect(await off.json()).toEqual({ name, archived: false });
  });

  test('captures notes and links, once per id', async ({ request }) => {
    const denied = await request.post('/api/v1/capture', { headers: auth(readOnly), data: { text: 'hello' } });
    expect(denied.status()).toBe(403);
    const empty = await request.post('/api/v1/capture', { headers: auth(all), data: { title: 'nothing else' } });
    expect(empty.status()).toBe(400);
    const badUrl = await request.post('/api/v1/capture', { headers: auth(all), data: { url: 'javascript:alert(1)' } });
    expect(badUrl.status()).toBe(400);

    const note = await request.post('/api/v1/capture', { headers: auth(all), data: { text: 'Try 75% hydration next time' } });
    expect(note.status()).toBe(201);
    expect((await note.json()).capture).toMatchObject({ source: 'capture', type: 'note', text: 'Try 75% hydration next time', url: null });

    const id = randomBytes(8).toString('hex');
    const data = { id, url: 'https://example.org/notes', title: 'Notes on sourdough hydration', date: '2026-11-29T04:12:00Z' };
    const first = await request.post('/api/v1/capture', { headers: auth(all), data });
    expect(first.status()).toBe(201);
    const saved = (await first.json()).capture;
    expect(saved).toMatchObject({ id, type: 'bookmark', url: 'https://example.org/notes', date: '2026-11-29T04:12:00.000Z' });
    const again = await request.post('/api/v1/capture', { headers: auth(all), data: { ...data, title: 'changed' } });
    expect(again.status()).toBe(200);
    expect((await again.json()).capture).toEqual(saved);

    const info = await (await request.get('/api/v1', { headers: auth(all) })).json();
    expect(info.features).toContain('capture');
    expect(info.features).toContain('capture-media');
  });

  test('captures a photo or a voice note and serves it back', async ({ request }) => {
    const id = randomBytes(8).toString('hex');
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const saved = await request.post('/api/v1/capture', {
      headers: auth(all),
      multipart: { id, text: 'Starter after feeding', file: { name: 'starter.png', mimeType: 'image/png', buffer: png } }
    });
    expect(saved.status()).toBe(201);
    const capture = (await saved.json()).capture;
    expect(capture).toMatchObject({ id, type: 'photo', text: 'Starter after feeding', media: { kind: 'photo', contentType: 'image/png', size: png.length, url: `/api/v1/capture/${id}/media` } });
    const file = await request.get(capture.media.url, { headers: auth(readOnly) });
    expect(file.status()).toBe(200);
    expect(file.headers()['content-type']).toBe('image/png');
    expect(Buffer.from(await file.body()).equals(png)).toBe(true);
    expect((await request.get(capture.media.url)).status()).toBe(401);

    const voice = await request.post('/api/v1/capture', { headers: auth(all), multipart: { file: { name: 'note.m4a', mimeType: 'audio/mp4', buffer: Buffer.from('fake audio') } } });
    expect(voice.status()).toBe(201);
    expect((await voice.json()).capture).toMatchObject({ type: 'voice-note', text: null, media: { kind: 'audio' } });

    // Two tries with one id at once save it once
    const twice = randomBytes(8).toString('hex');
    const tries = await Promise.all([1, 2].map(() => request.post('/api/v1/capture', { headers: auth(all), multipart: { id: twice, file: { name: 'a.png', mimeType: 'image/png', buffer: png } } })));
    expect(tries.map((r) => r.status()).sort()).toEqual([200, 201]);

    const pdf = await request.post('/api/v1/capture', { headers: auth(all), multipart: { file: { name: 'a.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') } } });
    expect(pdf.status()).toBe(415);
    const missing = await request.get('/api/v1/capture/0000000000000000/media', { headers: auth(readOnly) });
    expect(missing.status()).toBe(404);
  });

  test.describe('sync and schedule', () => {
    // Both point away from the real CLI and the real ~/Library/LaunchAgents
    test.skip(!process.env.OTSO_CLI || !process.env.OTSO_LAUNCH_AGENTS, 'Set OTSO_CLI to tests/fake-otso.mjs and OTSO_LAUNCH_AGENTS to a temporary folder');

    test('starts one sync at a time and reports its output', async ({ request }) => {
      const denied = await request.post('/api/v1/sync', { headers: auth(readOnly), data: {} });
      expect(denied.status()).toBe(403);
      const bad = await request.post('/api/v1/sync', { headers: auth(all), data: { sources: ['../etc'] } });
      expect(bad.status()).toBe(400);
      const started = await request.post('/api/v1/sync', { headers: auth(all), data: { sources: ['notes'] } });
      expect(started.status()).toBe(202);
      expect((await started.json()).sync).toMatchObject({ running: true, sources: ['notes'] });
      const again = await request.post('/api/v1/sync', { headers: auth(all), data: {} });
      expect(again.status()).toBe(409);
      let sync;
      for (let i = 0; i < 30; i++) {
        sync = (await (await request.get('/api/v1/sync', { headers: auth(readOnly) })).json()).sync;
        if (!sync.running) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(sync).toMatchObject({ running: false, ok: true });
      expect(sync.output).toContain('✓ notes: 3 new');
    });

    test('turns the schedule on, changes it and turns it off', async ({ request }) => {
      const denied = await request.put('/api/v1/schedule', { headers: auth(readOnly), data: { everyMinutes: 30 } });
      expect(denied.status()).toBe(403);
      const bad = await request.put('/api/v1/schedule', { headers: auth(all), data: { everyMinutes: 2 } });
      expect(bad.status()).toBe(400);
      const on = await (await request.put('/api/v1/schedule', { headers: auth(all), data: { everyMinutes: 30 } })).json();
      expect(on.schedule).toMatchObject({ installed: true, everyMinutes: 30, sources: [] });
      const read = await (await request.get('/api/v1/schedule', { headers: auth(readOnly) })).json();
      expect(read.schedule.everyMinutes).toBe(30);
      // Changing only the interval keeps the folders the agent was installed with
      const plist = join(process.env.OTSO_LAUNCH_AGENTS!, 'run.otso.sync.plist');
      writeFileSync(plist, readFileSync(plist, 'utf8').replace(/<key>OTSO_DATA_DIR<\/key>\n<string>[^<]*<\/string>/, '<key>OTSO_DATA_DIR</key>\n<string>/Volumes/Archive/otso</string>'));
      await request.put('/api/v1/schedule', { headers: auth(all), data: { everyMinutes: 45 } });
      expect(readFileSync(plist, 'utf8')).toContain('<string>/Volumes/Archive/otso</string>');
      const off = await (await request.put('/api/v1/schedule', { headers: auth(all), data: { everyMinutes: null } })).json();
      expect(off.schedule).toMatchObject({ installed: false, everyMinutes: null });
    });
  });
});
