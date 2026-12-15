/**
 * What each Otso client can do, for the feature grid on reference/apps/compare.
 * Every "yes" here was checked against the code on main:
 *   iPhone, iPad and Mac  packages/otso-ios (the Mac is the same app through Mac Catalyst)
 *   Android               packages/otso-android
 *   reMarkable            packages/otso-remarkable
 *   Obsidian              packages/otso-obsidian
 *   Otso Search           packages/otso-search (the web app on the Mac that holds the archive)
 *   CLI                   packages/otso-cli
 * "next" means the code is in an open pull request and not on main yet.
 * When a feature lands, change its cell here and on the app's own page.
 */
export type ClientId = 'ios' | 'mac' | 'android' | 'remarkable' | 'obsidian' | 'web' | 'cli';

export type Has = 'yes' | 'next' | 'no' | 'na';

/** A cell: what the client has, and an optional short note shown under it. */
export type Cell = Has | [Has, string];

export interface Client {
	id: ClientId;
	name: string;
	href: string;
	/** How far along it is, in a few words. */
	state: string;
}

export interface Feature {
	name: string;
	note?: string;
	has: Record<ClientId, Cell>;
}

export interface FeatureGroup {
	title: string;
	features: Feature[];
}

export const CLIENTS: Client[] = [
	{ id: 'ios', name: 'iPhone and iPad', href: '/reference/apps/ios/', state: 'Build from source' },
	{ id: 'mac', name: 'Mac', href: '/reference/apps/ios/#on-the-mac', state: 'Build from source' },
	{ id: 'android', name: 'Android', href: '/reference/apps/android/', state: 'Builds in CI' },
	{ id: 'remarkable', name: 'reMarkable 2', href: '/reference/apps/remarkable/', state: 'Tried on one tablet' },
	{ id: 'obsidian', name: 'Obsidian', href: '/reference/apps/obsidian/', state: 'Tested outside Obsidian' },
	{ id: 'web', name: 'Otso Search (web)', href: '/tutorials/run-local-search/', state: 'Works today' },
	{ id: 'cli', name: 'CLI', href: '/reference/apps/cli/', state: 'Works today' },
];

/** Shorthand for a row that only the apps that post can have. */
const posting = (ios: Cell, mac: Cell, android: Cell, remarkable: Cell, obsidian: Cell): Record<ClientId, Cell> => ({
	ios,
	mac,
	android,
	remarkable,
	obsidian,
	web: 'no',
	cli: 'no',
});

export const FEATURES: FeatureGroup[] = [
	{
		title: 'Posting to your website (Micropub)',
		features: [
			{
				name: 'Sign in with your domain',
				note: 'IndieAuth, or paste an access token',
				has: posting('yes', 'yes', 'yes', ['yes', 'from a browser on your phone or computer'], 'next'),
			},
			{
				name: 'Every post type',
				note: 'Notes, articles, photos, replies, bookmarks, likes, reposts, events, reviews, itineraries, code, weight, exercise',
				has: posting('yes', 'yes', 'yes', ['yes', 'photos are drawings'], ['next', 'the type property']),
			},
			{
				name: 'Drafts kept on the device',
				has: posting('yes', 'yes', 'yes', 'yes', ['next', 'notes in a folder']),
			},
			{
				name: 'List, search and edit your published posts',
				note: 'From Micropub q=source. The phone apps edit text posts; events and other forms are edited on the site',
				has: posting(
					['yes', 'text posts'],
					['yes', 'text posts'],
					['yes', 'text posts'],
					'yes',
					['no', 'edits a post named in edits'],
				),
			},
			{
				name: 'Delete a post',
				has: posting('yes', 'yes', 'yes', 'yes', 'no'),
			},
			{
				name: 'Copies to Mastodon and Bluesky',
				note: 'The syndication targets your site offers',
				has: posting('yes', 'yes', 'yes', 'yes', ['next', 'the syndicate-to property']),
			},
			{
				name: 'Social text with live counts and threads',
				note: 'Write what goes to each network',
				has: posting('yes', 'yes', 'no', 'yes', 'no'),
			},
			{
				name: 'Write in Markdown, styled as you type',
				has: posting('yes', 'yes', 'yes', ['next', 'plain Markdown today'], ['next', 'Obsidian’s editor']),
			},
			{
				name: 'Checklists and slash commands',
				has: posting('no', 'no', 'no', 'next', ['next', 'Obsidian’s own']),
			},
			{
				name: 'Photos from the camera or library',
				has: posting('yes', 'yes', 'yes', 'na', ['next', 'pictures embedded in the note']),
			},
			{
				name: 'Drawings',
				note: 'Cropped and uploaded as a PNG',
				has: posting('no', 'no', 'no', ['yes', 'in the text of an article in the next update'], 'no'),
			},
			{
				name: 'Choose the main picture',
				note: 'Sent as featured',
				has: posting('no', 'no', 'no', 'next', 'no'),
			},
			{
				name: 'Voice notes in a post',
				has: posting('yes', 'yes', 'yes', 'na', 'no'),
			},
			{
				name: 'Location',
				has: posting(['yes', 'from the device'], ['yes', 'from the device'], ['yes', 'from the device'], ['yes', 'typed'], ['next', 'typed']),
			},
			{
				name: 'Publish offline',
				note: 'Posts, edits and deletions wait in a queue and send when the site can be reached',
				has: posting(['no', 'drafts only'], ['no', 'drafts only'], ['no', 'drafts only'], 'yes', ['no', 'drafts only']),
			},
			{
				name: 'Drafts on GitHub',
				note: 'Drafts saved on one device appear on the others',
				has: posting(['yes', 'both ways'], ['yes', 'both ways'], ['yes', 'both ways'], ['next', 'both ways'], ['no', 'snapshots through the drafts hub']),
			},
			{
				name: 'Live drafts through the drafts hub',
				note: 'Type into one draft on two devices at once; every change is kept',
				has: posting('no', 'no', 'no', 'no', ['next', 'both ways, live']),
			},
			{
				name: 'Share from other apps',
				has: posting('yes', 'yes', 'yes', 'na', 'na'),
			},
			{
				name: 'Keyboard shortcuts',
				has: posting('yes', 'yes', 'no', 'yes', ['next', 'Obsidian’s hotkeys']),
			},
		],
	},
	{
		title: 'Your archive',
		features: [
			{
				name: 'Search the archive',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'yes', cli: ['yes', 'otso search'] },
			},
			{
				name: 'Today and On this day',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'yes', cli: 'no' },
			},
			{
				name: 'Everything from one day',
				has: { ios: 'yes', mac: 'yes', android: 'no', remarkable: 'no', obsidian: 'no', web: 'yes', cli: ['yes', 'otso day'] },
			},
			{
				name: 'Sources: size, last sync, failures',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: ['yes', 'coverage page'], cli: ['yes', 'otso status'] },
			},
			{
				name: 'Archive a source you stopped using',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'yes', cli: ['yes', 'otso archive'] },
			},
			{
				name: 'Sync now and set the schedule',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'no', cli: ['yes', 'otso sync, otso schedule'] },
			},
			{
				name: 'Capture a note, link, photo or voice note',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'no', cli: 'no' },
			},
			{
				name: 'Recent results offline',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'no', cli: 'no' },
			},
			{
				name: 'On This Day widget',
				has: { ios: 'yes', mac: 'yes', android: 'yes', remarkable: 'no', obsidian: 'no', web: 'no', cli: 'no' },
			},
			{
				name: 'Connect accounts, import exports, build the index',
				has: { ios: 'no', mac: 'no', android: 'no', remarkable: 'no', obsidian: 'no', web: 'no', cli: 'yes' },
			},
		],
	},
];
