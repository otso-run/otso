/** The slots the core defines. A plugin can define its own with `defineSlot`. */
import { defineSlot } from './kit';
import type { ContentStoreFactory, Fetcher } from './content-store';
import type { BlobStore } from './platform';

/** Checks an access token: resolves with the client, or throws a ProtocolError. */
export interface AuthProvider {
	authorize(request: Request, scope: string, options?: { fetcher?: Fetcher; bodyToken?: string }): Promise<{ me: string; clientId?: string }>;
}

/** Public, immutable uploads: photos, video and audio. */
export interface MediaStore {
	blobs: BlobStore;
	/** Keys are stored under this prefix inside `blobs`. */
	prefix: string;
	/** A separate public origin serving the same keys, when the site does not serve them itself. */
	baseUrl?: string;
}

/** Where published posts are kept. */
export const CONTENT_STORE = defineSlot<ContentStoreFactory>('content-store');
/** A second, private store for drafts. */
export const DRAFTS_STORE = defineSlot<ContentStoreFactory>('drafts-store');
export const AUTH = defineSlot<AuthProvider>('auth');
export const MEDIA_STORE = defineSlot<MediaStore>('media-store');
