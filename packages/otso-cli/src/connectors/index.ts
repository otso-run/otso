import type { Connector } from './types.js';
import { arena } from './arena.js';
import { readwise } from './readwise.js';
import { pinboard } from './pinboard.js';
import { raindrop } from './raindrop.js';
import { lastfm } from './lastfm.js';
import { github } from './github.js';
import { mastodon } from './mastodon.js';
import { bluesky } from './bluesky.js';
import { foursquare } from './foursquare.js';
import { notion } from './notion.js';
import { todoist } from './todoist.js';
import { granola } from './granola.js';
import { spotify } from './spotify.js';
import { claude } from './claude.js';
import { chatgpt } from './chatgpt.js';
import { linkedin } from './linkedin.js';
import { twitter } from './twitter.js';
import { googleTakeout } from './google-takeout.js';
import { appleCalendar } from './calendar.js';
import { gmail } from './gmail.js';
import { safari, helium, imessage, appleNotes, applePhotos, applePodcasts, things, timing } from './local.js';

import { devonthink } from './devonthink.js';
import { omnifocus } from './omnifocus.js';
import { obsidian, iaWriter } from './markdown.js';
import { zotero } from './zotero.js';
import { appleReminders } from './reminders.js';
import { googleChrome, arc, dia } from './browsers.js';

export type { Connector } from './types.js';

export const CONNECTORS: Connector[] = [
  // API: authenticate once, then sync incrementally
  arena,
  readwise,
  pinboard,
  raindrop,
  lastfm,
  github,
  mastodon,
  bluesky,
  foursquare,
  notion,
  todoist,
  granola,
  // Archive exports
  spotify,
  claude,
  chatgpt,
  linkedin,
  twitter,
  googleTakeout,
  gmail,
  // Local macOS databases
  safari,
  helium,
  googleChrome,
  arc,
  dia,
  imessage,
  appleNotes,
  applePhotos,
  applePodcasts,
  things,
  devonthink,
  omnifocus,
  obsidian,
  iaWriter,
  zotero,
  appleReminders,
  appleCalendar,
  timing,
];

export function getConnector(id: string): Connector | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

export function requireConnector(id: string): Connector {
  const c = getConnector(id);
  if (!c) throw new Error(`Unknown source "${id}". Known sources: ${CONNECTORS.map((c) => c.id).join(', ')}`);
  return c;
}
