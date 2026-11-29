import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { API_VERSION } from '$lib/server/v1/http';

// Discovery for the Otso apps: where the API lives. Needs no token.
// Behind an HTTPS proxy such as `tailscale serve`, the request reaches Otso Search as plain HTTP,
// so take the scheme from the proxy's X-Forwarded-Proto. The host and port come from the Host
// header, which the proxy passes through. The apps refuse an API on another scheme, host or port.
export const GET: RequestHandler = async ({ url, request }) => {
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim().toLowerCase();
  const origin = proto === 'https' || proto === 'http' ? `${proto}://${url.host}` : url.origin;
  return json(
    { otso: { api: `${origin}/api/v1`, versions: [API_VERSION] } },
    { headers: { 'Cache-Control': 'max-age=300', Vary: 'X-Forwarded-Proto' } }
  );
};
