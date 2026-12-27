/**
 * Every source the site talks about, and whether it works today.
 * Shipped entries mirror packages/otso-cli/src/connectors/index.ts; keep the
 * two in step when a connector lands.
 */
export type How = 'api' | 'export' | 'local';
export type SourceStatus = 'shipped' | 'in progress' | 'planned';

export interface Source {
        name: string;
        id?: string; // the name the CLI uses
        how: How;
        what: string;
        status: SourceStatus;
}

export const HOW: Record<How, { title: string; blurb: string }> = {
        api: {
                title: 'Accounts',
                blurb: 'Sign in once with otso auth, then otso sync fetches only what changed.',
        },
        local: {
                title: 'Apps on your Mac',
                blurb: 'otso sync reads a temporary copy of the app’s own database. Nothing leaves the Mac.',
        },
        export: {
                title: 'Exports',
                blurb: 'otso ingest shows how to request the archive, then reads the zip or folder.',
        },
};

const s = (name: string, id: string, how: How, what: string): Source => ({ name, id, how, what, status: 'shipped' });
const p = (name: string, how: How, what: string, status: SourceStatus = 'planned'): Source => ({ name, how, what, status });

export const SOURCES: Source[] = [
        // Accounts
        s('Are.na', 'arena', 'api', 'Blocks and channels'),
        s('AT Protocol', 'atproto', 'api', 'Your whole repo, every app, with images'),
        s('Audible', 'audible', 'api', 'Library and listening time (unofficial API)'),
        s('Bandcamp', 'bandcamp', 'api', 'Collection and wishlist (unofficial API)'),
        s('Bluesky', 'bluesky', 'api', 'Posts, reposts, likes, bookmarks'),
        s('Foursquare', 'foursquare', 'api', 'Swarm check-ins'),
        s('GitHub', 'github', 'api', 'Activity'),
        s('Granola', 'granola', 'api', 'Meeting notes and transcripts'),
        s('Last.fm', 'lastfm', 'api', 'Scrobbles'),
        s('Fastmail', 'fastmail', 'api', 'Mail over JMAP'),
        s('Loomio', 'loomio', 'api', 'Discussions, comments and polls'),
        s('Lunch Money', 'lunchmoney', 'api', 'Transactions'),
        s('Mastodon', 'mastodon', 'api', 'Posts, boosts, favourites, bookmarks'),
        s('Micro.blog', 'microblog', 'api', 'Posts and bookmarks'),
        s('MLTSHP', 'mltshp', 'api', 'Files you posted and liked, with images'),
        s('Notion', 'notion', 'api', 'Pages'),
        s('Oura', 'oura', 'api', 'Sleep, readiness, activity, workouts'),
        s('Pinboard', 'pinboard', 'api', 'Bookmarks'),
        s('Raindrop.io', 'raindrop', 'api', 'Bookmarks and highlights'),
        s('Readwise', 'readwise', 'api', 'Highlights and Reader full text'),
        s('RescueTime', 'rescuetime', 'api', 'Time per app and site'),
        s('Spotify', 'spotify', 'api', 'Recent plays, plus the export'),
        s('Todoist', 'todoist', 'api', 'Tasks, open and completed'),
        s('Tumblr', 'tumblr', 'api', 'Posts you liked, plus a blog export'),
        s('Zulip', 'zulip', 'api', 'Your messages and DMs'),
        // Apps on the Mac
        s('Apple Calendar', 'apple-calendar', 'local', 'Events from every account'),
        s('Contacts', 'contacts', 'local', 'People, plus any vCard file'),
        s('Apple Notes', 'apple-notes', 'local', 'Notes'),
        s('Apple Photos', 'apple-photos', 'local', 'Photo metadata'),
        s('Apple Podcasts', 'apple-podcasts', 'local', 'Listening history'),
        s('Apple Reminders', 'apple-reminders', 'local', 'Reminders'),
        s('Messages', 'imessage', 'local', 'Conversations'),
        s('Safari', 'safari', 'local', 'History, per Mac'),
        s('Chrome', 'google-chrome', 'local', 'History, per Mac'),
        s('Arc', 'arc', 'local', 'History, per Mac'),
        s('Dia', 'dia', 'local', 'History, per Mac'),
        s('Helium', 'helium', 'local', 'History, per Mac'),
        s('Coding agents', 'agent-sessions', 'local', 'Claude Code, Codex, Gemini CLI sessions'),
        s('DEVONthink', 'devonthink', 'local', 'Documents, notes, bookmarks'),
        s('Git', 'git', 'local', 'Your commits in local repositories'),
        s('iA Writer', 'ia-writer', 'local', 'Notes'),
        s('Obsidian', 'obsidian', 'local', 'Vault notes'),
        s('OmniFocus', 'omnifocus', 'local', 'Tasks and projects'),
        s('reMarkable', 'remarkable', 'local', 'Documents, tags and highlights'),
        s('Things 3', 'things', 'local', 'Tasks'),
        s('Timing', 'timing', 'local', 'App and document usage'),
        s('Zotero', 'zotero', 'local', 'Items, notes, annotations'),
        // Exports
        s('23andMe', '23andme', 'export', 'Raw genotype data, to query'),
        s('Apple privacy export', 'apple-privacy', 'export', 'Game Center, purchases, sign-ins'),
        s('ChatGPT', 'chatgpt', 'export', 'Chats, voice transcripts, Codex tasks'),
        s('Claude', 'claude', 'export', 'Chats, projects, artifacts'),
        s('Facebook', 'facebook', 'export', 'Posts, comments, reactions'),
        s('Facebook Messenger', 'facebook-messenger', 'export', 'Chats, including encrypted ones'),
        s('Gmail', 'gmail', 'export', 'Mail from a Takeout mbox'),
        s('Google Takeout', 'google-takeout', 'export', '16 Google products, incl. Location History'),
        s('LinkedIn', 'linkedin', 'export', 'Messages'),
        s('Twitter / X', 'twitter', 'export', 'Tweets and likes'),
        // Not built yet
        p('Apple Music', 'export', 'Play history from the Apple privacy export', 'in progress'),
        p('Apple Health', 'export', 'Workouts and measurements'),
        p('Instagram', 'export', 'Posts and messages'),
        p('Kindle', 'export', 'Highlights'),
        p('Goodreads', 'export', 'Shelves'),
        p('Reddit', 'export', 'Posts and saves'),
        p('Slack', 'export', 'Messages'),
        p('Discord', 'export', 'Messages'),
        p('WhatsApp', 'export', 'Chats'),
        p('Signal', 'local', 'Messages'),
        p('Shell history', 'local', 'Commands'),
        p('Strava', 'api', 'Activities'),
        p('Flickr', 'api', 'Photos'),
        p('Hypothesis', 'api', 'Annotations'),
        p('Instapaper', 'api', 'Saved articles'),
        p('Email over IMAP', 'api', 'Mail without a Takeout'),
];

export const shipped = SOURCES.filter((x) => x.status === 'shipped');
export const notYet = SOURCES.filter((x) => x.status !== 'shipped');
