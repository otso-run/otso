import type { BlobStore } from '@otso/core';

/** Where the site's owner posts, so their own social copies can be told from anyone else's. */
export interface OwnAccounts {
	mastodon?: { origin: string; user: string };
	/** A Bluesky handle, such as you.example.com. */
	bluesky?: string;
}

export interface MentionsConfig {
	state: BlobStore;
	/** The site's origin, such as https://example.com. */
	origin: string;
	/** The site's host name. Mentions of `www.` plus this host count too. */
	host: string;
	/** A webmention.io API token. Without one, Webmentions are not copied. */
	webmentionIoToken?: string;
	accounts: OwnAccounts;
	/** The path of the site's list of posts with social copies. */
	targetsPath: string;
}

/** `https://mastodon.example/@you` as an origin and a user name. */
export function mastodonAccount(profile: string | undefined): OwnAccounts['mastodon'] {
	if (!profile) return undefined;
	const url = new URL(profile);
	const user = url.pathname.match(/^\/@([\w.-]+)\/?$/)?.[1];
	if (url.protocol !== 'https:' || !user) throw new Error('The Mastodon profile must look like https://mastodon.example/@you');
	return { origin: url.origin, user };
}
