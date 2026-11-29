import { execFileSync } from 'node:child_process';
import { renderUnicodeCompact } from 'uqr';
import { SCOPES, createToken, pairingLink, readTokens, revokeTokens, tokensPath, type Scope } from '../core/api-tokens.js';
import { displayPath, readSettings } from '../core/paths.js';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** An http(s) URL with no path, query or credentials, without a trailing slash. */
export function normalizeServerUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`"${raw}" isn't a URL. Use the address the phone can reach, like https://my-mac.example.ts.net:5180`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The server URL must start with https:// or http://');
  if (url.username || url.password) throw new Error("The server URL can't contain a user name or password.");
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('Give only the server address, without a path, like https://my-mac.example.ts.net:5180');
  }
  return url.origin;
}

export function parseScopes(raw: string | undefined): Scope[] {
  if (!raw) return [...SCOPES];
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = list.filter((s) => !(SCOPES as readonly string[]).includes(s));
  if (bad.length || !list.length) throw new Error(`Scopes are ${SCOPES.join(', ')}; got "${raw}"`);
  if (!list.includes('read')) list.unshift('read');
  return [...new Set(list)] as Scope[];
}

export async function pairCommand(opts: { url?: string; name?: string; scopes?: string; noQr?: boolean; open?: boolean }) {
  const raw = opts.url ?? readSettings().searchUrl;
  if (!raw) {
    fail(
      'Which address can your phone reach Otso Search on? Pass it once with --url, or save it:\n' +
        '  otso config set search-url https://my-mac.example.ts.net:5180'
    );
  }
  let server: string;
  let scopes: Scope[];
  try {
    server = normalizeServerUrl(raw);
    scopes = parseScopes(opts.scopes);
  } catch (err) {
    fail((err as Error).message);
  }
  if (opts.open && process.platform !== 'darwin') fail('--open needs the Otso app on this Mac. On another device, run otso pair and scan the code.');
  const fallback = opts.open ? 'Mac' : 'Phone';
  const name = (opts.name ?? fallback).trim().slice(0, 60) || fallback;
  const { token, entry } = await createToken(name, scopes);
  const link = pairingLink(server, token, name);

  if (server.startsWith('http://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(server)) {
    console.log('⚠ This address uses http://, so the token travels unencrypted. Prefer https, e.g. through tailscale serve.\n');
  }
  if (opts.open) {
    // The app registers otso://, so this asks "Connect to Otso?" there. The token never lands in the terminal.
    try {
      execFileSync('open', [link]);
    } catch {
      await revokeTokens([entry.id]);
      fail("Couldn't open the Otso app. Is it installed on this Mac? Nothing was paired.");
    }
    console.log(`Opened the Otso app on this Mac. Choose Connect there.`);
    console.log(`Token ${entry.id} "${name}" can: ${scopes.join(', ')}. Revoke it with: otso tokens revoke ${entry.id}`);
    return;
  }
  if (!opts.noQr) {
    console.log('Scan this with your phone\'s camera to open it in the Otso app:\n');
    console.log(renderUnicodeCompact(link, { border: 1 }));
  }
  console.log(`\nOr paste this link in the app under Settings → Otso Server:\n${link}\n`);
  console.log(`Token ${entry.id} "${name}" can: ${scopes.join(', ')}. It isn't shown again.`);
  console.log(`Revoke it with: otso tokens revoke ${entry.id}`);
}

export async function tokensCommand(action?: string, ids: string[] = []) {
  if (action === 'revoke') {
    if (!ids.length) fail('Usage: otso tokens revoke <id or name>...');
    const gone = await revokeTokens(ids);
    if (!gone.length) fail(`No token matches ${ids.join(', ')}. List them with: otso tokens`);
    for (const t of gone) console.log(`✓ Revoked ${t.id} "${t.name}"`);
    return;
  }
  if (action) fail(`Unknown action "${action}". Use: otso tokens, or otso tokens revoke <id>`);
  const tokens = readTokens();
  if (!tokens.length) {
    console.log('No phones are paired. Pair one with: otso pair');
    return;
  }
  for (const t of tokens) {
    console.log(`${t.id}  ${t.name.padEnd(20)}  ${t.scopes.join(',').padEnd(20)}  made ${t.created.slice(0, 10)}`);
  }
  console.log(`\nStored (as hashes) in ${displayPath(tokensPath())}. Revoke with: otso tokens revoke <id>`);
}
