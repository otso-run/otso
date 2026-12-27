import type { Connector } from './types.js';
import { arena } from './arena.js';
import { readwise } from './readwise.js';
import { pinboard } from './pinboard.js';
import { raindrop } from './raindrop.js';
import { lastfm } from './lastfm.js';
import { github } from './github.js';
import { mastodon } from './mastodon.js';
import { bluesky } from './bluesky.js';
import { atproto } from './atproto/index.js';
import { foursquare } from './foursquare.js';
import { notion } from './notion.js';
import { todoist } from './todoist.js';
import { granola } from './granola.js';
import { oura } from './oura.js';
import { loomio } from './loomio.js';
import { lunchMoney } from './lunchmoney.js';
import { rescueTime } from './rescuetime.js';
import { zulip } from './zulip.js';
import { microblog } from './microblog.js';
import { fastmail } from './fastmail.js';
import { bandcamp } from './bandcamp.js';
import { audible } from './audible.js';
import { spotify } from './spotify.js';
import { appleMusic } from './apple-music.js';
import { claude } from './claude.js';
import { chatgpt } from './chatgpt.js';
import { linkedin } from './linkedin.js';
import { twitter } from './twitter.js';
import { mltshp } from './mltshp.js';
import { tumblr } from './tumblr.js';
import { googleTakeout } from './google-takeout.js';
import { appleCalendar } from './calendar.js';
import { gmail } from './gmail.js';
import { facebook, facebookMessenger } from './facebook.js';
import { applePrivacy } from './apple-privacy.js';
import { twentyThreeAndMe } from './twentythreeandme.js';
import { safari, helium, imessage, appleNotes, applePhotos, applePodcasts, things, timing } from './local.js';

import { devonthink } from './devonthink.js';
import { omnifocus } from './omnifocus.js';
import { obsidian, iaWriter } from './markdown.js';
import { zotero } from './zotero.js';
import { appleReminders } from './reminders.js';
import { googleChrome, arc, dia } from './browsers.js';
import { appleContacts } from './contacts.js';
import { agentSessions } from './agents.js';
import { git } from './git.js';
import { remarkable } from './remarkable.js';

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
  atproto,
  foursquare,
  notion,
  todoist,
  granola,
  oura,
  loomio,
  lunchMoney,
  rescueTime,
  zulip,
  microblog,
  fastmail,
  bandcamp,
  audible,
  mltshp,
  tumblr,
  // Archive exports
  spotify,
  appleMusic,
  claude,
  chatgpt,
  linkedin,
  twitter,
  googleTakeout,
  gmail,
  facebook,
  facebookMessenger,
  applePrivacy,
  twentyThreeAndMe,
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
  appleContacts,
  agentSessions,
  git,
  remarkable,
];

export function getConnector(id: string): Connector | undefined {
  return CONNECTORS.find((c) => c.id === id);
}

export function requireConnector(id: string): Connector {
  const c = getConnector(id);
  if (!c) throw new Error(`Unknown source "${id}". Known sources: ${CONNECTORS.map((c) => c.id).join(', ')}`);
  return c;
}
