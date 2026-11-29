import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { API_VERSION } from '$lib/server/v1/http';

// Discovery for the Otso apps: where the API lives. Needs no token.
export const GET: RequestHandler = async ({ url }) =>
  json({ otso: { api: `${url.origin}/api/v1`, versions: [API_VERSION] } }, { headers: { 'Cache-Control': 'max-age=300' } });
