import { json } from '@sveltejs/kit';
import { findToken, type Scope, type StoredToken } from '../tokens';

/**
 * Shared pieces of the Otso API (/api/v1). The contract is written up in
 * specs/protocols/otso-api-v1.md; keep the two in step.
 */

export const API_VERSION = 1;
export const FEATURES = ['search', 'documents', 'timeline', 'on-this-day', 'day', 'sources', 'archive', 'capture', 'capture-media', 'sync', 'schedule', 'mcp', 'photos'] as const;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function problem(status: number, code: string, message: string, headers?: Record<string, string>) {
  return json({ error: { code, message } }, { status, headers });
}

/**
 * The token a request carries, checked for one scope. Every /api/v1 route
 * except discovery needs one, even from this Mac, because the API is meant to
 * be reached from a phone over the network.
 */
export async function authorize(request: Request, scope: Scope): Promise<StoredToken> {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) throw new ApiError(401, 'unauthorized', 'Send a token from `otso pair` as "Authorization: Bearer <token>".');
  const token = await findToken(match[1]);
  if (!token) throw new ApiError(401, 'unauthorized', 'This token is unknown or was revoked. Pair again with `otso pair`.');
  if (!token.scopes.includes(scope)) throw new ApiError(403, 'forbidden', `This token doesn't have the "${scope}" scope.`);
  return token;
}

/** Runs a handler, turning ApiError and unexpected failures into JSON errors. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) {
      return problem(err.status, err.code, err.message, err.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : undefined);
    }
    console.error('[api/v1]', err);
    return problem(503, 'unavailable', 'The search index could not be read.');
  }
}

export function intParam(url: URL, name: string, fallback: number, min: number, max: number): number {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new ApiError(400, 'bad_request', `${name} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

export function listParam(url: URL, name: string): string[] | undefined {
  const raw = url.searchParams.get(name);
  const list = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  return list.length ? list : undefined;
}

/** A YYYY-MM month parameter, or undefined. */
export function monthParam(url: URL, name: string): string | undefined {
  const raw = url.searchParams.get(name);
  if (!raw) return undefined;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(raw)) throw new ApiError(400, 'bad_request', `${name} must be a month like 2024-03.`);
  return raw;
}

/** Seconds since the epoch to an ISO 8601 date-time, or null for undated entries. */
export const isoDate = (ts: number | null | undefined) => (ts && ts > 0 ? new Date(ts * 1000).toISOString() : null);
