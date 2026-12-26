# Otso for reMarkable

A Micropub client for the reMarkable 2: load your posts, edit them, and publish new ones of every type
the iPhone app has, written with the Type Folio or drawn with the Marker. It works offline: everything
you publish goes into a queue on the tablet and is sent when your site can be reached.

It is a standalone app built with reMarkable's official Qt Quick SDK. While it's open, the tablet's own
interface is stopped (only one app can draw on the screen); quitting brings it back.

## What it does

- **Posts:** lists your posts (from Micropub `q=source`, or your site's feed when the server doesn't list
  posts), searches them, and opens one to read, edit, delete or send copies to more places. Hold one to copy its link.
- **Writing:** notes, articles, replies, bookmarks, likes, reposts, photos (drawings), events, reviews,
  itineraries, code, weight and exercise, with tags, slug, date, location, visibility, channel, site drafts,
  text format and syndication targets. Details shows the exact request your site will receive.
- **Links and mentions:** `[[` and part of a post's name lists your posts to link to, and `]]` after one post's exact
  name links it. `@` lists people you follow on Bluesky and Mastodon, read from their public APIs once a day and kept
  on the tablet. Neither runs in code or HTML posts.
- **Drafts list:** newest first, by title or in your own order (the sort icon). In your own order, drag a draft by
  its handle, or choose one with the arrow keys and press Ctrl+Up or Ctrl+Down. Hold a draft for its tags, Move to
  top, Duplicate and Delete. The tag icon shows only drafts that have every tag you pick. With the drafts hub, the
  order and the tags are the same on every device.
- **Drawings:** a full-screen canvas in the tablet's fast Pen refresh, with the Marker's eraser.
  The drawing is cropped to what you drew, uploaded to your media endpoint, and added with alt text.
- **Social text:** for Bluesky and Mastodon, write the text of the copies with live counts as each network
  counts them, one text for all or one for each, as a thread you can split.
- **Offline:** drafts save as you type. Published posts, edits and deletions wait in a queue and retry with
  backoff. If the connection drops while sending, the post is held so it isn't published twice: you choose
  to send it again or move it back to drafts. A refusal from your site shows its reason.
- **Without the Type Folio:** the page turns to portrait and a keyboard comes up on the screen when a text
  field has the cursor. Two thumbs can overlap, holding a letter offers its accents, and the second page of keys
  starts with Markdown's characters. "hide" puts it away; a tap in the text brings it back. Attaching the Folio
  turns the page back to landscape. Settings > Screen can hold either orientation.
- **Power and battery:** the power button works as usual, and the battery is at the right of the top bar.
  Unused for 10 minutes, it sleeps by itself unless it's charging (Settings > Screen has other times). After a wake
  Otso reopens the draft you were in. A newly installed version loads by itself after a
  minute without use. "Switch to reMarkable", at the bottom of Settings, goes back to the tablet's own
  interface.
- **Calm screen:** black on white, no animation, a steady cursor that never blinks, and paging instead of
  smooth scrolling: a quick swipe turns a page.

## Signing in

Passkeys can't work on the tablet itself, so signing in happens in a browser on your computer or phone:

1. Open Sign in on the tablet. It shows an address, such as `http://10.11.99.1:8418` over USB, and a
   six-digit code. After five wrong codes the page locks until you open Sign in again.
2. Open that address in a browser, enter the code, and either sign in with your website (IndieAuth, with
   PKCE; your site's sign-in and passkeys work as usual) or paste an access token.
3. With IndieAuth, your site sends the browser to `https://www.otso.run/app/remarkable/`, which hands it
   back to the tablet's address on your local network. That page only forwards to private addresses.

You can also type a token on the tablet. The token is stored only on the tablet, readable by root alone.

## Keyboard

Ctrl+N new article · Ctrl+Enter publish · Ctrl+S save draft · Ctrl+D details · Ctrl+P draw · Ctrl+F search ·
Ctrl+R refresh · Ctrl+Up/Down move the chosen draft · Esc or Ctrl+W back · Ctrl+H home · Page Up/Down · Ctrl+Q quit

## Building

The core (Micropub, IndieAuth, storage, queue) has no interface and is tested on a computer with Qt 6:

```sh
cmake -S . -B build -G Ninja -DOTSO_APP=OFF -DOTSO_TESTS=ON -DCMAKE_PREFIX_PATH=/path/to/Qt/6.x/gcc_64
cmake --build build && ctest --test-dir build --output-on-failure
```

The tests run against a made-up site on 127.0.0.1 (`tests/fakesite.cpp`); `OTSO_ALLOW_LOCAL_HTTP=1`
lets them use plain http there, and nothing else does.

For the tablet, build with the reMarkable SDK (3.29 or later, Qt 6.10) for the rM2. The drafts hub's Automerge
library (`automerge/`) is Rust, built by cargo during the CMake build, so the build machine also needs Rust with
the tablet's target (`rustup target add armv7-unknown-linux-gnueabihf`) and network access for its crates the
first time. Qt WebSockets, when the SDK has it, turns on live editing of the open draft; without it drafts still
sync with the hub in rounds.


```sh
source /opt/codex/rm2/<version>/environment-setup-cortexa7hf-neon-remarkable-linux-gnueabi
cmake -S . -B build-rm2 -G Ninja && cmake --build build-rm2
scripts/install.sh build-rm2/otso --run
```

`scripts/install.sh` copies the app and `scripts/run.sh` to `/home/root/otso` over SSH (key sign-in
must already work) and starts it. `run.sh` stops the reMarkable interface, runs Otso, and starts the
interface again when Otso quits or crashes.

To open Otso from the tablet itself, install the power-button launcher once:

```sh
scripts/install-launcher.sh build-rm2/otso-tripletap
```

Then press the power button three times quickly. One press still sleeps and wakes the tablet. The
launcher is a small systemd service; a reMarkable software update removes it, so run the script again
after updating (`--remove` takes it off).

To try the interface on a computer with made-up data:

```sh
python3 scripts/demo-data.py /tmp/otso-demo
OTSO_DATA_DIR=/tmp/otso-demo OTSO_ALLOW_LOCAL_HTTP=1 build/otso
```

Set `OTSO_SHOTS=<folder>` as well to save a screenshot of each screen and quit.

## Versions and release notes

The newest version in `release-notes.md` is the app's version, and its list opens once on the tablet after an update.
A change people will notice starts a new version there, with a line saying what's new.

## Files on the tablet

Everything lives in `~/.local/share/otso-remarkable` (`OTSO_DATA_DIR` overrides it): `account.json`
(the token, mode 600), `preferences.json`, `config.json` (your server's `q=config`, so the composer works
offline), `library.json`, `drafts/`, `media/` (drawings until they're uploaded), `outbox/` and `otso.log`
(screens, taps and sends, never post text or tokens).

## Environment

- `OTSO_ROTATION`: 0, 90, 180 or 270, instead of following the Type Folio (90, landscape, with it; 0 without).
- `OTSO_KEYBOARD=off` and `OTSO_BATTERY=62` (`62+` for charging): on a computer, stand in for a detached Folio and
  for the battery.
- `OTSO_DATA_DIR`: where the app keeps its files.

## Notes

The battery and the Folio's connector (`/sys/pogo/status/pogo_connected`) are read from the kernel in
`src/core/tabletinfo.cpp`. So is a cover switch (an input device with `SW_LID`), but a reMarkable 2 on OS 3.30 has
none: two recordings of its inputs, pins and interrupts showed nothing when the cover closed, and its own interface
didn't sleep either. Where there is one, closing the cover sleeps. `otso.log` records each change.

The on-screen keyboard is Otso's own (`ScreenKeyboard.qml`). reMarkable's SDK doesn't include one, Qt Virtual
Keyboard is GPL or commercial and would have to be built and shipped with the app, and the MIT-licensed ones for Qt
that we looked at (OpenVirtualKeyboard, cutekeyboard) are written for Qt 5 or don't say they support Qt 6.

The fast refresh uses `EPScreenModeItem`, an undocumented part of reMarkable's e-paper plugin, looked up
at run time. If a future OS removes it, drawing still works with the normal refresh.
