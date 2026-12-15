/**
 * How a WebSocket that can't send headers, such as a browser's, signs in to the hub. Kept apart
 * from the Worker so clients can import it alone (`@otso/drafts-hub/protocol`).
 */

/** The subprotocol a browser offers, and the hub answers with, when the token travels as one. */
export const SUBPROTOCOL = 'otso-drafts';
export const BEARER_PROTOCOL = 'otso.bearer.';

/** A token as a WebSocket subprotocol: base64url, since a subprotocol can't hold every character a token can. */
export function bearerProtocol(token: string): string {
	const bytes = new TextEncoder().encode(token);
	return BEARER_PROTOCOL + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
