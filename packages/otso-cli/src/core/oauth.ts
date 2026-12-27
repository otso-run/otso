import { execa } from 'execa';

/**
 * The browser half of an OAuth sign-in for API sources that need one
 * (Foursquare, Spotify). Serves http://127.0.0.1:<port>/callback for up to
 * 15 minutes, opens the service's consent page in the default browser, and
 * resolves with the authorization code it redirects back with. The developer
 * app must list that exact redirect URI.
 */

export const OAUTH_PORT = 8765;
export const redirectUri = (port = OAUTH_PORT) => `http://127.0.0.1:${port}/callback`;

/**
 * For services that refuse a callback on 127.0.0.1 (Tumblr) or may not hand
 * back the state (MLTSHP): a page on
 * otso.run that sends the browser on to redirectUri(), code and all.
 * Source: packages/otso.run/src/pages/app/callback/index.astro.
 */
export const RELAY_REDIRECT_URI = 'https://www.otso.run/app/callback/';

/** How the consent page is opened; tests swap this for a fake browser. */
export const oauthBrowser = { open: (url: string): Promise<unknown> => execa('open', [url]) };

/** What the browser shows at the end. Takes the one-time code out of the address bar. */
const resultPage = (title: string, message: string) => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,">
<title>${title} · Otso</title>
<style>
  :root { color-scheme: light dark; }
  body { min-height: 100vh; margin: 0; display: grid; place-content: center; text-align: center; font: 17px/1.5 system-ui, sans-serif; }
  main { max-width: 26em; padding: 2em; }
  small { font-weight: 600; opacity: .6; }
  h1 { font-size: 1.9em; line-height: 1.2; margin: .4em 0; }
  p { margin: 0; opacity: .75; }
</style>
<main><small>Otso</small><h1>${title}</h1><p>${message}</p></main>
<script>history.replaceState(null, '', '/callback')</script>
</html>`;

export interface OAuthOptions {
  /** The consent page URL, already carrying client_id, redirect_uri and scope. */
  authorizeUrl: string;
  port?: number;
  timeoutMs?: number;
  /**
   * Accept a reply without a state, for services that may not return it
   * (MLTSHP). A state that comes back must still match.
   */
  stateOptional?: boolean;
  /** Swappable in tests. */
  openBrowser?: (url: string) => Promise<unknown>;
  log?: (message: string) => void;
}

export async function waitForAuthorizationCode(opts: OAuthOptions): Promise<string> {
  const port = opts.port ?? OAUTH_PORT;
  const state = crypto.randomUUID();
  const url = new URL(opts.authorizeUrl);
  url.searchParams.set('state', state);

  let settle!: { resolve: (code: string) => void; reject: (err: Error) => void };
  const done = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  const page = (title: string, msg: string) => new Response(resultPage(title, msg), { headers: { 'content-type': 'text/html; charset=utf-8', connection: 'close' } });

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    fetch(req) {
      const u = new URL(req.url);
      if (u.pathname !== '/callback') return new Response('Not found', { status: 404 });
      const returned = u.searchParams.get('state');
      if (returned !== state && !(opts.stateOptional && returned === null)) return page('Link out of date', 'This sign-in link is from an earlier try. Run otso auth again.');
      const error = u.searchParams.get('error');
      if (error) {
        settle.reject(new Error(`Sign-in was not completed (${error})`));
        return page('Sign-in cancelled', 'Nothing was connected. You can close this tab.');
      }
      const code = u.searchParams.get('code');
      if (!code) return page('Sign-in didn’t finish', 'No authorization code came back. Run otso auth again.');
      settle.resolve(code);
      return page('Signed in', 'You can close this tab and go back to otso.');
    },
  });
  const timer = setTimeout(() => settle.reject(new Error('Timed out waiting for the browser sign-in')), opts.timeoutMs ?? 15 * 60_000);
  try {
    opts.log?.(`Opening your browser to sign in. If it doesn't open, visit:\n${url}`);
    await (opts.openBrowser ?? oauthBrowser.open)(url.toString());
    opts.log?.(`Waiting for you to approve in the browser (listening on 127.0.0.1:${port}; keep this terminal open)…`);
    return await done;
  } finally {
    clearTimeout(timer);
    // Let the browser finish loading the page above: closing its connection
    // at once makes it retry and end on "refused to connect".
    await Promise.race([server.stop(), new Promise((r) => setTimeout(r, 1000))]);
    server.stop(true);
  }
}
