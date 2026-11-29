import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getConfigDir } from './paths.js';

/**
 * Tokens for the Otso API (/api/v1 on Otso Search), one per paired phone.
 * They live in ~/.otso/config/api-tokens.json, owner-only. Only a SHA-256
 * hash of each token is kept, so the file can't be used to sign in; the token
 * itself is shown once, when it's made. otso-search reads the same file (see
 * packages/otso-search/src/lib/server/tokens.ts).
 */

export const SCOPES = ['read', 'archive', 'capture', 'sync'] as const;
export type Scope = (typeof SCOPES)[number];

export interface ApiToken {
  id: string;
  name: string;
  hash: string;
  scopes: Scope[];
  created: string;
}

export const tokensPath = () => join(getConfigDir(), 'api-tokens.json');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function readTokens(): ApiToken[] {
  const file = tokensPath();
  if (!existsSync(file)) return [];
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')).tokens;
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function writeTokens(tokens: ApiToken[]): Promise<void> {
  const dir = getConfigDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const file = tokensPath();
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ tokens }, null, 2) + '\n', { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600);
}

/** Makes a token and stores its hash. Returns the token itself, which isn't kept anywhere. */
export async function createToken(name: string, scopes: Scope[]): Promise<{ token: string; entry: ApiToken }> {
  const token = `otso_${randomBytes(32).toString('base64url')}`;
  const hash = hashToken(token);
  const entry: ApiToken = { id: hash.slice(0, 8), name, hash, scopes, created: new Date().toISOString() };
  await writeTokens([...readTokens(), entry]);
  return { token, entry };
}

/** Removes tokens by id or name. Returns the ones removed. */
export async function revokeTokens(idsOrNames: string[]): Promise<ApiToken[]> {
  const all = readTokens();
  const gone = all.filter((t) => idsOrNames.includes(t.id) || idsOrNames.includes(t.name));
  if (gone.length) await writeTokens(all.filter((t) => !gone.includes(t)));
  return gone;
}

/**
 * The link a phone opens to pair: otso://pair?server=<url>&token=<token>.
 * The app reads it from a QR code or a pasted link.
 */
export function pairingLink(server: string, token: string, name?: string): string {
  const q = new URLSearchParams({ server, token });
  if (name) q.set('name', name);
  return `otso://pair?${q}`;
}

/**
 * A read-only token this Mac's own CLI uses for `otso mcp` and `otso search`, so a local
 * AI client needs no secret in its config. Unlike the phones' tokens it is kept in full,
 * owner-only, in ~/.otso/config/local-token, next to the other credentials. It is listed by
 * `otso tokens` as "This Mac (CLI)"; revoking it makes the next command make a new one.
 */
export const localTokenPath = () => join(getConfigDir(), 'local-token');
export const LOCAL_TOKEN_NAME = 'This Mac (CLI)';

export async function localToken(): Promise<string> {
  const file = localTokenPath();
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim();
    const hash = hashToken(saved);
    if (saved.startsWith('otso_') && readTokens().some((t) => t.hash === hash)) return saved;
  }
  // One local token at a time: an older one whose file is gone can't be used anyway
  await revokeTokens([LOCAL_TOKEN_NAME]);
  const { token } = await createToken(LOCAL_TOKEN_NAME, ['read']);
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, token + '\n', { mode: 0o600 });
  await rename(tmp, file);
  await chmod(file, 0o600);
  return token;
}
