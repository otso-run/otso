/** The slots the core defines. A plugin can define its own with `defineSlot`. */
import { defineSlot } from './kit';
import type { ContentStoreFactory, RequestScope } from './content-store';
import type { BlobStore } from './platform';

/** Checks an access token: resolves with the client, or throws a ProtocolError. */
export interface AuthProvider {
	authorize(request: Request, scope: string, options?: RequestScope & { bodyToken?: string }): Promise<{ me: string; clientId?: string }>;
}

/** Public, immutable uploads: photos, video and audio. */
export interface MediaStore {
	blobs: BlobStore;
	/** Keys are stored under this prefix inside `blobs`. */
	prefix: string;
	/** A separate public origin serving the same keys, when the site does not serve them itself. */
	baseUrl?: string;
	/** The path the site serves uploads under when there is no `baseUrl`. `/media/` by default. */
	path?: string;
}

/** Where published posts are kept. */
export const CONTENT_STORE = defineSlot<ContentStoreFactory>('content-store');
/** A second, private store for drafts. */
export const DRAFTS_STORE = defineSlot<ContentStoreFactory>('drafts-store');
export const AUTH = defineSlot<AuthProvider>('auth');
export const MEDIA_STORE = defineSlot<MediaStore>('media-store');
/** Which file paths a store may touch. A preset provides it; without one, any safe relative path is allowed. */
export const CONTENT_PATH_RULE = defineSlot<(path: string) => boolean>('content-path-rule');

/** A network posts can be sent to. Listed in Micropub's `syndicate-to`. */
export interface SyndicationTarget {
	id: string; name: string;
	/** Advertised to clients that write threads: characters per post, and how a link is counted. */
	limits?: { characters: number; 'link-length': number | 'actual' };
}
export const SYNDICATION_TARGETS = defineSlot<SyndicationTarget>('syndication-targets', { multiple: true });

/** A post file that was just written. `previous` is the file before the change, when there was one. */
export interface SavedPost { path: string; markdown: string; previous?: string; previousPath?: string; commit?: string }
/**
 * Takes a saved post and queues what follows from it (Webmentions, syndication).
 * Resolves false when queueing failed and will be retried from the public site later.
 */
export const PUBLICATION_QUEUE = defineSlot<(post: SavedPost) => Promise<boolean>>('publication-queue');
/** Rewrites a post file before it is saved, for example to save a copy of a post it replies to. */
export const DOCUMENT_ENRICHERS = defineSlot<(markdown: string) => Promise<string>>('document-enrichers', { multiple: true });

/** What an account page shows about a connection. Never a token, a secret or a key. */
export interface ConnectionStatus {
	connected: boolean;
	/** The account that approved, such as user@social.example or a handle. */
	account?: string;
	accountUrl?: string;
	connectedAt?: number;
	/** The last time the connection carried a post. */
	lastUsedAt?: number;
	/** Why the connection needs making again. */
	problem?: string;
	/** Anything else worth a line, such as a fallback credential that was used instead. */
	note?: string;
}
/**
 * An account on another service that the owner connects by signing in there (OAuth), so no
 * token has to be pasted into settings. A plugin provides one; the plugin that serves the
 * owner's account page lists them and runs the sign-in, so only the signed-in owner can start it.
 *
 * `connect` and `finish` throw a `DeliveryError` whose message can be shown to the owner.
 */
export interface Connection {
	id: string;
	name: string;
	status(): Promise<ConnectionStatus>;
	/**
	 * Begin: resolves with the other service's sign-in page. `binding` is a random value the
	 * host also sets as a cookie, so only the browser that started can finish.
	 */
	connect(binding: string): Promise<string>;
	/** Finish from the callback's query, with the binding cookie's value if the browser sent one. */
	finish(query: URLSearchParams, binding: string | undefined): Promise<void>;
	/** Revoke what was granted, and forget it. */
	disconnect(): Promise<void>;
}
export const CONNECTIONS = defineSlot<Connection>('connections', { multiple: true });
/** Where a service sends the owner back after signing in: the redirect URI a connection registers. */
export const connectionCallback = (origin: string, id: string) => `${origin}/auth/connections/${id}/callback`;

/** A Mastodon account another plugin has credentials for, so an importer need not be given its own token. */
export interface MastodonAccess {
	/** The instance's HTTPS origin. */
	instance: string;
	/** A token for the account, or undefined when there is none to use right now. */
	token(): Promise<string | undefined>;
}
export const MASTODON_ACCESS = defineSlot<MastodonAccess>('mastodon-access');
