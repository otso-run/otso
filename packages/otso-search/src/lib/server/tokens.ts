import { createHash, timingSafeEqual } from 'crypto';
import { readFile, stat } from 'fs/promises';
import { homedir } from 'os';
import { join } from 'path';

/**
 * Tokens for the Otso API (/api/v1). `otso pair` and `otso tokens` in the CLI
 * write them to ~/.otso/config/api-tokens.json (see
 * packages/otso-cli/src/core/api-tokens.ts); this server only reads the file.
 * Only a SHA-256 hash of each token is stored.
 */

export type Scope = 'read' | 'archive' | 'capture' | 'sync';

export interface StoredToken {
  id: string;
  name: string;
  hash: string;
  scopes: Scope[];
  created: string;
}

const configDir = () => process.env.OTSO_CONFIG_DIR || join(process.env.HOME || homedir(), '.otso', 'config');
export const tokensFile = () => join(configDir(), 'api-tokens.json');

let cache: { file: string; mtime: number; tokens: StoredToken[] } | null = null;

export async function loadTokens(): Promise<StoredToken[]> {
  const file = tokensFile();
  let mtime: number;
  try {
    mtime = (await stat(file)).mtimeMs;
  } catch {
    cache = null;
    return [];
  }
  if (cache && cache.file === file && cache.mtime === mtime) return cache.tokens;
  try {
    const list = JSON.parse(await readFile(file, 'utf8')).tokens;
    const tokens = Array.isArray(list)
      ? list.filter(
          (t): t is StoredToken =>
            t && typeof t.id === 'string' && typeof t.hash === 'string' && /^[0-9a-f]{64}$/.test(t.hash) && Array.isArray(t.scopes)
        )
      : [];
    cache = { file, mtime, tokens };
    return tokens;
  } catch {
    return [];
  }
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The stored token a bearer token matches, or null. */
export async function findToken(token: string): Promise<StoredToken | null> {
  if (!token.startsWith('otso_') || token.length > 200) return null;
  const hash = Buffer.from(hashToken(token), 'hex');
  for (const t of await loadTokens()) {
    if (timingSafeEqual(hash, Buffer.from(t.hash, 'hex'))) return t;
  }
  return null;
}
