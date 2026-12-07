import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, hashToken, pairingLink, readTokens, revokeTokens } from '../src/core/api-tokens.js';
import { normalizeServerUrl, parseScopes } from '../src/commands/pair.js';

let dir: string;
const saved = process.env.OTSO_CONFIG_DIR;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'otso-tokens-'));
  process.env.OTSO_CONFIG_DIR = dir;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (saved === undefined) delete process.env.OTSO_CONFIG_DIR;
  else process.env.OTSO_CONFIG_DIR = saved;
});

describe('API tokens', () => {
  test('stores only a hash, owner-only', async () => {
    const { token, entry } = await createToken('Test phone', ['read', 'archive']);
    expect(token).toMatch(/^otso_[A-Za-z0-9_-]{43}$/);
    expect(entry.hash).toBe(hashToken(token));
    expect(entry.id).toBe(entry.hash.slice(0, 8));
    const file = join(dir, 'api-tokens.json');
    expect(readFileSync(file, 'utf8')).not.toContain(token);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readTokens().map((t) => t.name)).toEqual(['Test phone']);
  });

  test('revokes by id or name', async () => {
    const a = await createToken('One', ['read']);
    await createToken('Two', ['read']);
    expect((await revokeTokens([a.entry.id])).map((t) => t.name)).toEqual(['One']);
    expect((await revokeTokens(['Two'])).length).toBe(1);
    expect(readTokens()).toEqual([]);
    expect(await revokeTokens(['nope'])).toEqual([]);
  });

  test('pairing link carries server and token', () => {
    const link = new URL(pairingLink('https://mac.example.ts.net:5180', 'otso_abc', 'Phone'));
    expect(link.protocol).toBe('otso:');
    expect(link.searchParams.get('server')).toBe('https://mac.example.ts.net:5180');
    expect(link.searchParams.get('token')).toBe('otso_abc');
    expect(link.searchParams.get('name')).toBe('Phone');
  });
});

describe('pair options', () => {
  test('server URL is an origin', () => {
    expect(normalizeServerUrl('https://mac.example.ts.net:5180/')).toBe('https://mac.example.ts.net:5180');
    expect(() => normalizeServerUrl('ftp://x')).toThrow();
    expect(() => normalizeServerUrl('https://u:p@x')).toThrow();
    expect(() => normalizeServerUrl('https://x/api')).toThrow();
    expect(() => normalizeServerUrl('not a url')).toThrow();
  });

  test('scopes always include read', () => {
    expect(parseScopes(undefined)).toEqual(['read', 'archive', 'capture', 'sync']);
    expect(parseScopes('archive')).toEqual(['read', 'archive']);
    expect(() => parseScopes('write')).toThrow();
  });
});
