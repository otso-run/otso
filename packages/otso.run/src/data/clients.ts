/**
 * What each Otso client can do, for the feature grid on reference/apps/compare.
 * Every "yes" here was checked against the code on main:
 *   iPhone, iPad and Mac  packages/otso-ios (the Mac is the same app through Mac Catalyst)
 *   Android               packages/otso-android
 *   reMarkable            packages/otso-remarkable (much of it is in PR #139, which is still open)
 *   Obsidian              packages/otso-obsidian
 *   Light Phone III       packages/otso-lightphone
 *   Otso Search           packages/otso-search (the web app on the Mac that holds the archive)
 *   CLI                   packages/otso-cli
 * "next" means the code is in an open pull request and not on main yet.
 * When a feature lands, change its cell here and on the app's own page.
 */
export type ClientId = 'ios' | 'mac' | 'android' | 'remarkable' | 'obsidian' | 'lightphone' | 'web' | 'cli';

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
	{ id: 'android', name: 'Android', href: '/reference/apps/android/', state: 'Debug APK from CI' },
	{ id: 'remarkable', name: 'reMarkable 2', href: '/reference/apps/remarkable/', state: 'Tried on one tablet' },
	{ id: 'obsidian', name: 'Obsidian', href: '/reference/apps/obsidian/', state: 'Build from source' },
	{ id: 'lightphone', name: 'Light Phone III', href: '/reference/apps/lightphone/', state: 'Sideload' },
	{ id: 'web', name: 'Otso Search (web)', href: '/tutorials/run-local-search/', state: 'Works today' },
	{ id: 'cli', name: 'CLI', href: '/reference/apps/cli/', state: 'Works today' },
];

/** A row only the apps that post can have: Otso Search and the CLI don't post. */
const posting = (
	ios: Cell,
	mac: Cell,
	android: Cell,
	remarkable: Cell,
	obsidian: Cell,
	lightphone: Cell,
): Record<ClientId, Cell> => ({ ios, mac, android, remarkable, obsidian, lightphone, web: 'no', cli: 'no' });

/** A row about your archive, which the reMarkable, Obsidian and Light Phone apps don't read. */
const vault = (ios: Cell, mac: Cell, android: Cell, web: Cell, cli: Cell): Record<ClientId, Cell> => ({
	ios,
	mac,
	android,
	remarkable: 'no',
	obsidian: 'no',
	lightphone: 'no',
	web,
	cli,
});

export const FEATURES: FeatureGroup[] = [
	{
		title: 'Signing in',
		features: [
			{
				name: 'Sign in with your domain',
				note: 'IndieAuth, so passkeys work',
				has: posting('yes', 'yes', 'yes', ['yes', 'from a browser on your phone or computer'], 'yes', 'no'),
			},
			{
				name: 'Paste an access token instead',
				has: posting('yes', 'yes', 'yes', 'yes', 'no', ['yes', 'from the Tool Manager, or typed on the phone']),
			},
			{
				name: 'Hide post types you don’t use',
				has: posting('yes', 'yes', 'yes', 'yes', 'no', 'no'),
			},
		],
	},
	{
		title: 'Writing',
		features: [
			{
				name: 'Every post type',
				note: 'Notes, articles, photos, replies, bookmarks, likes, reposts, events, reviews, itineraries, code, weight, exercise',
				has: posting(
					'yes',
					'yes',
					'yes',
					['yes', 'photos are drawings'],
					['yes', 'the type property'],
					['no', 'sets the type; writes the title and text'],
				),
			},
			{
				name: 'Write in Markdown, styled as you type',
				has: posting(
					'yes',
					'yes',
					'yes',
					['next', 'plain Markdown today'],
					['yes', 'Obsidian’s editor'],
					['yes', 'marks hide off the line you’re on'],
				),
			},
			{
				name: 'Formatting buttons',
				note: 'Bold, italic, headings, links',
				has: posting('yes', 'yes', 'yes', 'next', ['yes', 'Obsidian’s own'], 'no'),
			},
			{
				name: 'Link to your own posts with [[',
				note: 'Type part of a post’s name and pick it',
				has: posting('no', 'no', 'yes', 'no', 'no', 'no'),
			},
			{
				name: 'Lists continue on Return',
				has: posting('yes', 'yes', 'no', 'next', ['yes', 'Obsidian’s own'], 'yes'),
			},
			{
				name: 'Indent and outdent list items',
				has: posting('no', 'no', 'no', ['next', 'Tab and Shift+Tab'], ['yes', 'Obsidian’s own'], ['yes', 'two spaces']),
			},
			{
				name: 'Tick a checklist item with a tap',
				has: posting('no', 'no', 'no', 'next', ['yes', 'Obsidian’s own'], 'yes'),
			},
			{
				name: 'Move a line or a list item',
				note: 'With the items nested under it',
				has: posting(
					'no',
					'no',
					'no',
					['next', 'Alt+Up and Alt+Down'],
					['yes', 'Obsidian’s Move line commands'],
					['yes', 'hold and drag'],
				),
			},
			{
				name: 'Slash commands',
				has: posting('no', 'no', 'no', 'next', ['yes', 'Obsidian’s own'], 'no'),
			},
			{
				name: 'Undo and redo',
				has: posting('yes', 'yes', 'no', ['next', 'Alt+Z and Alt+Shift+Z'], 'yes', 'no'),
			},
			{
				name: 'Voice typing',
				has: posting(
					['yes', 'the keyboard’s dictation'],
					['yes', 'macOS dictation'],
					['yes', 'the keyboard’s voice typing'],
					'no',
					['yes', 'the system’s dictation'],
					['yes', 'on the phone, with no network'],
				),
			},
			{
				name: 'Select, cut, copy and paste',
				has: posting('yes', 'yes', 'yes', 'yes', 'yes', 'yes'),
			},
			{
				name: 'Read a draft before typing into it',
				note: 'Markdown shown as formatting',
				has: posting('no', 'no', 'no', 'no', ['yes', 'reading view'], 'yes'),
			},
			{
				name: 'Focus mode',
				note: 'Hides everything but your words',
				has: posting('no', 'no', 'no', 'next', 'no', 'no'),
			},
			{
				name: 'Keyboard shortcuts',
				has: posting('yes', 'yes', 'no', 'yes', ['yes', 'Obsidian’s hotkeys'], 'na'),
			},
		],
	},
	{
		title: 'Post details',
		features: [
			{
				name: 'Tags, slug and date',
				has: posting('yes', 'yes', 'yes', 'yes', ['yes', 'properties'], ['yes', 'post settings']),
			},
			{
				name: 'Visibility and channel',
				has: posting('yes', 'yes', 'yes', 'yes', ['yes', 'properties'], ['yes', 'post settings']),
			},
			{
				name: 'Post as a draft on your site',
				note: 'Sent with post-status: draft',
				has: posting('yes', 'yes', 'yes', ['next', 'Publish as draft'], ['yes', 'the post-status property'], 'yes'),
			},
			{
				name: 'Location',
				has: posting(
					['yes', 'from the device'],
					['yes', 'from the device'],
					['yes', 'from the device'],
					['yes', 'typed'],
					['yes', 'typed'],
					['yes', 'typed'],
				),
			},
			{
				name: 'Photos from the camera or library',
				has: posting('yes', ['yes', 'library only'], 'yes', 'na', ['yes', 'pictures embedded in the note'], 'no'),
			},
			{
				name: 'Describe each photo',
				note: 'Alt text',
				has: posting('yes', 'yes', 'yes', ['yes', 'drawings'], ['yes', 'in the embed'], 'no'),
			},
			{
				name: 'Reorder photos',
				has: posting('yes', 'yes', 'no', 'no', ['yes', 'move the embeds'], 'no'),
			},
			{
				name: 'A photo by web address, or your last upload',
				has: posting('yes', 'yes', 'yes', 'no', ['yes', 'the photo-url property'], 'no'),
			},
			{
				name: 'Drawings',
				note: 'Cropped and uploaded as a PNG',
				has: posting('no', 'no', 'no', ['yes', 'in the text of an article in the next update'], 'no', 'no'),
			},
			{
				name: 'Choose the main picture',
				note: 'Sent as featured',
				has: posting('no', 'no', 'no', 'next', 'no', 'no'),
			},
			{
				name: 'Voice notes in a post',
				has: posting('yes', 'yes', 'yes', 'na', 'no', 'no'),
			},
			{
				name: 'Preview of the page you’re linking to',
				note: 'Its title and picture, for bookmarks and replies',
				has: posting('yes', 'yes', 'yes', 'no', 'no', 'no'),
			},
			{
				name: 'Markdown or HTML for each post type',
				has: posting('yes', 'yes', 'yes', 'no', ['yes', 'Send Markdown'], ['yes', 'Markdown or plain text per draft']),
			},
			{
				name: 'See the exact Micropub request',
				note: 'And choose form or JSON encoding',
				has: posting('yes', 'yes', 'yes', 'no', 'no', 'no'),
			},
		],
	},
	{
		title: 'Drafts',
		features: [
			{
				name: 'Drafts kept on the device',
				note: 'Closing a post keeps it',
				has: posting('yes', 'yes', 'yes', 'yes', ['yes', 'notes in a folder'], 'yes'),
			},
			{
				name: 'Search your drafts',
				has: posting(['yes', 'by title'], ['yes', 'by title'], ['yes', 'by title'], 'next', ['yes', 'Obsidian’s search'], 'no'),
			},
			{
				name: 'Sort drafts by last change or title',
				has: posting(
					'yes',
					'yes',
					'yes',
					['no', 'newest first'],
					['yes', 'in the drafts Base'],
					'yes',
				),
			},
			{
				name: 'Put drafts in your own order',
				note: 'The same order on every device, through the drafts hub',
				has: posting(
					['yes', 'hold and drag, or Move to Top'],
					['yes', 'drag, or Move to Top'],
					['yes', 'drag by the handle, or Move to Top'],
					'no',
					'no',
					['yes', 'drag by the handle, or Move to top'],
				),
			},
			{
				name: 'Tag a draft from the list',
				has: posting(['yes', 'hold the draft'], ['yes', 'right-click the draft'], ['yes', 'hold the draft'], 'no', ['yes', 'in the drafts Base'], ['yes', 'hold the draft']),
			},
			{
				name: 'Filter drafts by tags',
				has: posting('yes', 'yes', 'yes', 'no', ['yes', 'in the drafts Base'], 'yes'),
			},
			{
				name: 'List only drafts, without posts',
				has: posting(['yes', 'the Drafts tab'], ['yes', 'the Drafts tab'], ['yes', 'the Drafts tab'], 'no', ['yes', 'in the drafts Base'], ['yes', 'it only has drafts']),
			},
			{
				name: 'Change a draft’s type from the list',
				has: posting('no', 'no', 'no', 'no', ['yes', 'right-click the draft, or drag it on the Base’s board'], ['yes', 'hold the draft']),
			},
			{
				name: 'Duplicate a draft',
				has: posting('no', 'no', 'no', 'next', 'no', 'no'),
			},
			{
				name: 'Live drafts through the drafts hub',
				note: 'Type into one draft on two devices at once; every change is kept',
				has: posting('yes', 'yes', 'yes', 'next', 'yes', 'yes'),
			},
			{
				name: 'See where other devices are typing',
				note: 'Each one’s cursor, with its name',
				has: posting('yes', 'yes', 'yes', 'next', 'yes', 'yes'),
			},
			{
				name: 'Offline edits merge later',
				note: 'Through the drafts hub',
				has: posting('yes', 'yes', 'yes', 'next', 'yes', 'yes'),
			},
			{
				name: 'A posted draft leaves every device',
				has: posting('yes', 'yes', 'yes', 'no', 'yes', 'yes'),
			},
			{
				name: 'Drafts on GitHub',
				note: 'Drafts saved on one device appear on the others',
				has: posting(
					['yes', 'both ways'],
					['yes', 'both ways'],
					['yes', 'both ways'],
					['next', 'both ways'],
					['no', 'snapshots through the drafts hub'],
					['no', 'snapshots through the drafts hub'],
				),
			},
		],
	},
	{
		title: 'Your published posts',
		features: [
			{
				name: 'List, search and edit your posts',
				note: 'From Micropub q=source. The phone apps edit text posts; events and other forms are edited on the site',
				has: posting(
					['yes', 'text posts'],
					['yes', 'text posts'],
					['yes', 'text posts'],
					'yes',
					['no', 'edits a post named in edits'],
					['yes', 'text posts'],
				),
			},
			{
				name: 'Posts grouped by date, with a filter for each kind',
				has: posting('yes', 'yes', 'no', ['next', 'a month scrubber'], 'no', 'no'),
			},
			{
				name: 'Open a post on the web or copy its link',
				has: posting('yes', 'yes', 'yes', 'no', ['yes', 'the url property'], 'no'),
			},
			{
				name: 'Delete a post',
				has: posting('yes', 'yes', 'yes', 'yes', 'no', 'no'),
			},
			{
				name: 'Publish offline',
				note: 'Posts, edits and deletions wait in a queue and send when the site can be reached',
				has: posting(
					['no', 'drafts only'],
					['no', 'drafts only'],
					['no', 'drafts only'],
					'yes',
					['no', 'drafts only'],
					['no', 'drafts only'],
				),
			},
		],
	},
	{
		title: 'Mastodon and Bluesky',
		features: [
			{
				name: 'Copies to Mastodon and Bluesky',
				note: 'The syndication targets your site offers',
				has: posting('yes', 'yes', 'yes', 'yes', ['yes', 'the syndicate-to property'], 'yes'),
			},
			{
				name: 'Social text with live counts',
				note: 'Write what goes to each network, or one text for all',
				has: posting('yes', 'yes', 'yes', 'yes', 'no', 'yes'),
			},
			{
				name: 'Threads: split, join and insert posts',
				has: posting('yes', 'yes', 'yes', ['next', 'split and add today'], 'no', ['yes', 'split to fit']),
			},
			{
				name: 'Counts in the publish bar',
				note: 'Each network’s count as you type the post itself',
				has: posting('yes', 'yes', 'yes', 'next', 'no', 'no'),
			},
			{
				name: 'Suggest accounts as you type an @mention',
				has: posting(['yes', 'in social text'], ['yes', 'in social text'], 'yes', 'no', 'no', 'no'),
			},
			{
				name: 'Like or repost from the share sheet',
				has: posting('yes', 'yes', 'yes', 'na', 'na', 'na'),
			},
		],
	},
	{
		title: 'Around the app',
		features: [
			{
				name: 'Share from other apps',
				has: posting('yes', 'yes', 'yes', 'na', 'na', 'na'),
			},
			{
				name: 'Shortcuts and links that start a post',
				has: posting(
					['yes', 'Shortcuts actions, otso:// links'],
					['yes', 'Shortcuts actions, otso:// links'],
					['yes', 'app shortcuts, otso:// links'],
					'no',
					['yes', 'commands'],
					'no',
				),
			},
			{
				name: 'Sleep, wake and Wi-Fi from inside the app',
				has: posting('na', 'na', 'na', 'next', 'na', 'na'),
			},
			{
				name: 'Crash reports to your drafts hub',
				has: posting('no', 'no', 'no', 'no', 'no', 'yes'),
			},
		],
	},
	{
		title: 'Your archive',
		features: [
			{
				name: 'Pair with the Mac that holds it',
				has: vault(
					['yes', 'scan the code or paste the link'],
					['yes', 'otso pair --open, or paste the link'],
					['yes', 'paste the link'],
					'na',
					['yes', 'otso pair makes the code'],
				),
			},
			{
				name: 'Search the archive',
				note: 'Matches highlighted',
				has: vault('yes', 'yes', 'yes', 'yes', ['yes', 'otso search']),
			},
			{
				name: 'Narrow a search by source or month',
				has: vault('yes', 'yes', 'no', 'yes', ['yes', '--sources, --from']),
			},
			{
				name: 'Newest or oldest first',
				has: vault('yes', 'yes', 'no', 'yes', ['yes', '--sort']),
			},
			{
				name: 'Recent and saved searches',
				has: vault('yes', 'yes', 'yes', ['yes', 'recent searches'], 'no'),
			},
			{
				name: 'Today and On this day',
				has: vault('yes', 'yes', 'yes', 'yes', 'no'),
			},
			{
				name: 'Everything from one day',
				note: 'Step to the day before or after',
				has: vault('yes', 'yes', 'no', 'yes', ['yes', 'otso day']),
			},
			{
				name: 'What else happened around the same time',
				note: 'On an entry',
				has: vault('yes', 'yes', 'no', 'no', 'no'),
			},
			{
				name: 'Photos from the archive',
				note: 'Apple Photos and Google Photos',
				has: vault('no', 'no', 'no', 'yes', 'no'),
			},
			{
				name: 'Sources: size, last sync, failures',
				has: vault('yes', 'yes', 'yes', ['yes', 'coverage page'], ['yes', 'otso status']),
			},
			{
				name: 'Sources that need attention listed first',
				has: vault('yes', 'yes', 'no', ['yes', 'coverage page'], 'no'),
			},
			{
				name: 'Archive a source you stopped using',
				has: vault('yes', 'yes', 'yes', 'yes', ['yes', 'otso archive']),
			},
			{
				name: 'Sync now and set the schedule',
				has: vault('yes', 'yes', 'yes', 'no', ['yes', 'otso sync, otso schedule']),
			},
			{
				name: 'Capture a note, link, photo or voice note',
				has: vault('yes', 'yes', 'yes', 'no', 'no'),
			},
			{
				name: 'Recent results offline',
				has: vault('yes', 'yes', 'yes', 'no', 'no'),
			},
			{
				name: 'On This Day widget',
				has: vault('yes', 'yes', 'yes', 'no', 'no'),
			},
			{
				name: 'Search it from AI clients',
				note: 'Over MCP',
				has: vault('no', 'no', 'no', ['yes', '/mcp'], ['yes', 'otso mcp']),
			},
			{
				name: 'Connect accounts, import exports, build the index',
				has: vault('no', 'no', 'no', 'no', 'yes'),
			},
		],
	},
];
