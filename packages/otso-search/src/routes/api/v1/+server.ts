import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { API_VERSION, FEATURES, authorize, handle } from '$lib/server/v1/http';

// What this server offers, and what the calling token may do.
export const GET: RequestHandler = ({ request }) =>
  handle(async () => {
    const token = await authorize(request, 'read');
    return json({
      version: API_VERSION,
      server: 'otso-search',
      // Only macOS has the launchd agent `otso schedule` installs
      features: FEATURES.filter((f) => f !== 'schedule' || process.platform === 'darwin' || !!process.env.OTSO_CLI),
      token: { id: token.id, name: token.name, scopes: token.scopes }
    });
  });
