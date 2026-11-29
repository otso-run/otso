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
  let all: string;
  let readOnly: string;
  test.beforeAll(() => {
    all = addToken(['read', 'archive', 'capture']);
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

  test('archives with the archive scope only', async ({ request }) => {
    const { sources } = await (await request.get('/api/v1/sources', { headers: auth(readOnly) })).json();
    const name = sources[0].name;
    const denied = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(readOnly), data: { archived: true } });
    expect(denied.status()).toBe(403);
    const on = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(all), data: { archived: true } });
    expect(await on.json()).toEqual({ name, archived: true });
    const off = await request.put(`/api/v1/sources/${name}/archived`, { headers: auth(all), data: { archived: false } });
    expect(await off.json()).toEqual({ name, archived: false });
  });
});
