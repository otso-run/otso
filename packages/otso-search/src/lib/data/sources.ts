// Category definitions with colors
// `label` is the short key shown in dense views; `name` is what people read in filters
export const CATEGORIES: Record<string, { label: string; name: string; color: string }> = {
  listen: { label: 'listen', name: 'Listening', color: '#10B981' },
  read: { label: 'read', name: 'Reading', color: '#F59E0B' },
  watch: { label: 'watch', name: 'Watching', color: '#FDE047' },
  browse: { label: 'browse', name: 'Browsing', color: '#A78BFA' },
  bookmark: { label: 'bookmark', name: 'Bookmarks', color: '#3B82F6' },
  code: { label: 'code', name: 'Code', color: '#A855F7' },
  social: { label: 'social', name: 'Social', color: '#4ECDC4' },
  message: { label: 'message', name: 'Messages', color: '#60A5FA' },
  people: { label: 'people', name: 'People', color: '#C4B5A0' },
  ai: { label: 'ai', name: 'AI chats', color: '#F472B6' },
  note: { label: 'note', name: 'Notes', color: '#EC4899' },
  photo: { label: 'photo', name: 'Photos', color: '#8B5CF6' },
  files: { label: 'files', name: 'Files', color: '#94A3B8' },
  tasks: { label: 'tasks', name: 'Tasks', color: '#FB923C' },
  event: { label: 'event', name: 'Events', color: '#F97316' },
  spend: { label: 'spend', name: 'Spending', color: '#84CC16' },
  travel: { label: 'travel', name: 'Places', color: '#06B6D4' },
  health: { label: 'health', name: 'Health', color: '#FF6B6B' },
};

// Source definitions mapping to categories
// `own` names the source when it stands by itself, where the plain label would
// read as a duplicate of its per-device or per-account siblings
export const SOURCES: Record<string, { label: string; cat: string; icon: string; own?: string }> = {
  // Listen (Music/Podcasts/Audiobooks)
  'spotify': { label: 'Spotify', cat: 'listen', icon: '●' },
  'lastfm': { label: 'Last.fm', cat: 'listen', icon: '♪' },
  'apple-music': { label: 'Apple Music', cat: 'listen', icon: '♫' },
  'bandcamp': { label: 'Bandcamp', cat: 'listen', icon: '◗' },
  'applemusic': { label: 'Apple Music', cat: 'listen', icon: '♫' },

  'apple-podcasts': { label: 'Podcasts', cat: 'listen', icon: '🎧' },
  'audible': { label: 'Audible', cat: 'listen', icon: '🎧' },

  // Watch (Video)
  'youtube': { label: 'YouTube', cat: 'watch', icon: '▶' },

  // Read (Articles/Books)
  'readwise': { label: 'Readwise', cat: 'read', icon: '📑' },
  'kindle': { label: 'Kindle', cat: 'read', icon: '📖' },
  'applebooks': { label: 'Apple Books', cat: 'read', icon: '📚' },
  'goodreads': { label: 'Goodreads', cat: 'read', icon: '📕' },
  'medium': { label: 'Medium', cat: 'read', icon: 'M' },

  // Browse (Web/App Usage)
  'safari': { label: 'Safari', own: 'Safari (older archive)', cat: 'browse', icon: '🧭' },
  'helium': { label: 'Helium', cat: 'browse', icon: '◎' },
  'google-chrome': { label: 'Chrome', cat: 'browse', icon: '◉' },
  'arc': { label: 'Arc', cat: 'browse', icon: '◠' },
  'dia': { label: 'Dia', cat: 'browse', icon: '◇' },
  'chrome': { label: 'Chrome', own: 'Chrome (Google export)', cat: 'browse', icon: '◉' },
  'google-search': { label: 'Google Search', cat: 'browse', icon: '🔍' },
  'google-activity': { label: 'Google Activity', cat: 'browse', icon: '🔍' },
  'atlas': { label: 'Atlas', cat: 'browse', icon: '🗺' },
  'timing': { label: 'Timing', cat: 'browse', icon: '⏱' },
  'rescuetime': { label: 'RescueTime', cat: 'browse', icon: '⏲' },

  // Bookmark (Saved/Starred)
  'pinboard': { label: 'Pinboard', cat: 'bookmark', icon: '📌' },
  'zotero': { label: 'Zotero', cat: 'bookmark', icon: '📚' },
  'arena': { label: 'Are.na', cat: 'bookmark', icon: '▢' },
  'raindrop': { label: 'Raindrop', cat: 'bookmark', icon: '💧' },
  'pinterest': { label: 'Pinterest', cat: 'bookmark', icon: '📌' },

  // Code (Development)
  'github': { label: 'GitHub', cat: 'code', icon: '⌥' },
  'vercel': { label: 'Vercel', cat: 'code', icon: '▲' },
  'netlify': { label: 'Netlify', cat: 'code', icon: '◆' },
  'git': { label: 'Git', cat: 'code', icon: '⎇' },
  'agent-sessions': { label: 'Coding agents', cat: 'ai', icon: '⌘' },
  'shell': { label: 'Shell', cat: 'code', icon: '$' },
  'cloudflare': { label: 'Cloudflare', cat: 'code', icon: '☁' },
  'gandi': { label: 'Gandi', cat: 'code', icon: '🌐' },
  'namecheap': { label: 'Namecheap', cat: 'code', icon: '🏷' },

  // Social (Public Posts)
  'twitter': { label: 'Twitter/X', cat: 'social', icon: '𝕏' },
  'bluesky': { label: 'Bluesky', cat: 'social', icon: '🦋' },
  'mastodon': { label: 'Mastodon', cat: 'social', icon: '🐘' },
  'tumblr': { label: 'Tumblr', cat: 'social', icon: 't' },
  'mltshp': { label: 'MLTSHP', cat: 'social', icon: 'm' },
  'linkedin': { label: 'LinkedIn', cat: 'social', icon: '🔗' },
  'facebook': { label: 'Facebook', cat: 'social', icon: 'f' },
  'microblog': { label: 'Micro.blog', cat: 'social', icon: '✶' },
  'blogger': { label: 'Blogger', cat: 'social', icon: 'B' },

  // Message (Email/Chat/DMs)
  'imessage': { label: 'Messages', cat: 'message', icon: '💬' },
  'messages': { label: 'Messages', cat: 'message', icon: '💬' },
  'facebook-messenger': { label: 'Messenger', cat: 'message', icon: '💭' },
  'slack': { label: 'Slack', cat: 'message', icon: '#' },
  'google-chat': { label: 'Google Chat', cat: 'message', icon: '💬' },
  'google-voice': { label: 'Google Voice', cat: 'message', icon: '☎' },
  'gmail': { label: 'Gmail', cat: 'message', icon: '✉' },
  'google-groups': { label: 'Google Groups', cat: 'message', icon: '👥' },
  'fastmail': { label: 'Fastmail', cat: 'message', icon: '✉' },
  'email': { label: 'Email', cat: 'message', icon: '✉' },
  'zulip': { label: 'Zulip', cat: 'message', icon: 'Z' },
  'loomio': { label: 'Loomio', cat: 'message', icon: '🗳' },

  // People (Address books)
  'contacts': { label: 'Contacts', cat: 'people', icon: '👤' },
  'google-contacts': { label: 'Google Contacts', cat: 'people', icon: '👤' },

  // AI (AI Assistants)
  'claude': { label: 'Claude', cat: 'ai', icon: '◑' },
  'chatgpt': { label: 'ChatGPT', cat: 'ai', icon: '◐' },
  'perplexity': { label: 'Perplexity', cat: 'ai', icon: '?' },
  'gemini': { label: 'Gemini', cat: 'ai', icon: '✦' },
  'notebooklm': { label: 'NotebookLM', cat: 'ai', icon: '📓' },

  // Note (Notes/Writing)
  'apple-notes': { label: 'Notes', cat: 'note', icon: '✏️' },
  'capture': { label: 'Capture', cat: 'note', icon: '📥' },
  'notion': { label: 'Notion', cat: 'note', icon: '▪' },
  'obsidian': { label: 'Obsidian', cat: 'note', icon: '◈' },
  'ia-writer': { label: 'iA Writer', cat: 'note', icon: '✍' },
  'remarkable': { label: 'reMarkable', cat: 'note', icon: '✎' },
  'devonthink': { label: 'DEVONthink', cat: 'note', icon: '🗄' },
  'granola': { label: 'Granola', cat: 'note', icon: '🥣' },
  'google-keep': { label: 'Keep', cat: 'note', icon: '💡' },

  // Photo (Photos)
  'apple-photos': { label: 'Photos', cat: 'photo', icon: '📸' },
  'googlephotos': { label: 'Google Photos', cat: 'photo', icon: '📷' },

  // Files (Cloud Storage)
  'gdrive': { label: 'Google Drive', cat: 'files', icon: '△' },
  'dropbox': { label: 'Dropbox', cat: 'files', icon: '📦' },
  'icloud': { label: 'iCloud', cat: 'files', icon: '☁️' },
  'google-takeout': { label: 'Google', cat: 'files', icon: '🔍' },

  // Tasks (Productivity)
  'things': { label: 'Things', cat: 'tasks', icon: '☑' },
  'todoist': { label: 'Todoist', cat: 'tasks', icon: '✔' },
  'omnifocus': { label: 'OmniFocus', cat: 'tasks', icon: '✓' },
  'apple-reminders': { label: 'Reminders', cat: 'tasks', icon: '☑' },

  // Event (Calendar)
  'calendar': { label: 'Calendar', cat: 'event', icon: '📅' },
  'apple-calendar': { label: 'Calendar', cat: 'event', icon: '📅' },
  'gcal': { label: 'Google Calendar', cat: 'event', icon: '📆' },

  // Spend (Financial)
  'copilot': { label: 'Copilot', cat: 'spend', icon: '💰' },
  'apple-privacy': { label: 'Apple', cat: 'spend', icon: '' },
  'amazon': { label: 'Amazon', cat: 'spend', icon: '📦' },
  'lunchmoney': { label: 'Lunch Money', cat: 'spend', icon: '🥗' },

  // Travel (Location)
  'foursquare': { label: 'Foursquare', cat: 'travel', icon: '📍' },
  'google-location': { label: 'Location History', cat: 'travel', icon: '⌖' },
  'googlemaps': { label: 'Google Maps', cat: 'travel', icon: '🗺' },
  'google-maps': { label: 'Google Maps', cat: 'travel', icon: '🗺' },

  // Health (Health & Fitness)
  'applehealth': { label: 'Apple Health', cat: 'health', icon: '❤️' },
  'oura': { label: 'Oura', cat: 'health', icon: '◯' },
  '23andme': { label: '23andMe', cat: 'health', icon: '🧬' },
};

const DEVICE_WORDS: Record<string, string> = {
  mac: 'Mac', macbook: 'MacBook', imac: 'iMac', iphone: 'iPhone', ipad: 'iPad',
  mini: 'mini', pro: 'Pro', air: 'Air', studio: 'Studio', max: 'Max'
};

// A device suffix is the Mac's hostname ("someones-macbook-pro"). The owner's
// name says nothing here and pushes the useful part out of view, so show the
// model alone ("MacBook Pro"). Account suffixes are left as they are.
function suffixLabel(suffix: string): string {
  const model = suffix.match(/(?:^|-)((?:mac|macbook|imac|iphone|ipad)(?:-[a-z0-9]+)*)$/)?.[1];
  if (!model) return suffix;
  return model.split('-').map((w) => DEVICE_WORDS[w] ?? w).join(' ');
}

// Get source info with fallback for unknown sources
// Per-device sources (safari-<device>) and per-account ones fall back to their
// base source, with the suffix shown so you can tell the Macs apart.
export function getSourceInfo(sourceName: string) {
  const exact = SOURCES[sourceName];
  if (exact) return exact.own ? { ...exact, label: exact.own } : exact;
  for (let i = sourceName.lastIndexOf('-'); i > 0; i = sourceName.lastIndexOf('-', i - 1)) {
    const base = SOURCES[sourceName.slice(0, i)];
    if (base) return { ...base, label: `${base.label} · ${suffixLabel(sourceName.slice(i + 1))}` };
  }
  return { label: sourceName, cat: 'files', icon: '📄' };
}

// Get category info
export function getCategoryInfo(catKey: string) {
  return CATEGORIES[catKey] || { label: catKey, name: catKey, color: '#525252' };
}

// Get category for a source
export function getSourceCategory(sourceName: string) {
  const source = getSourceInfo(sourceName);
  return getCategoryInfo(source.cat);
}
