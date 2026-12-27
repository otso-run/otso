# Otso Drafts for the Light Phone III

A small tool for the Light Phone III that writes and edits your Otso drafts and the posts on your site. Drafts sync through
your drafts hub (`packages/otso-drafts-hub`), live while one is open: words typed on the phone show up on the other
devices with the draft open as they're typed, and theirs appear on the phone.

It's built with the [Light SDK](https://github.com/lightphone/light-sdk) and meant to be sideloaded. Light's own
build service wouldn't take it, because it uses Automerge, which isn't on the SDK's list of allowed libraries.

## What it does

- **Drafts:** every draft on the hub, newest changes first, by title, or in your own order, where you drag drafts by
  their handles. Your own order is the same on every device. Tap a draft to open it, or **NEW** to start an article. Hold **NEW** to
  pick another type first.
- **Tags:** hold a draft and choose **Tags**. The draft's own tags are pills that a tap takes off, and typing in **Add a
  tag** finds the ones on your site and in your other drafts, or makes a new one. The tag icon under the
  list picks tags to filter by, and the list shows the drafts that have all of them.
- **Posts:** **POSTS** lists what's published on your site, newest first, with search. They're kept on the phone, so
  they can be read offline; likes and reposts are left out. Tap a post to read it as it is on the site now, and **EDIT**
  to change its title, text or tags. The edit is a draft like any other, on all your devices, until you choose **Update
  the post** in its options; leave without changing anything and no draft stays behind. Right
  after posting, **Edit the post** does the same. Hold a post in the list, or tap
  **COPY LINK**, to copy its address. Events, reviews and other forms can be read but not edited.
- **Editing:** the draft's title sits in the top bar (tap it to edit) and its text below in reading size, typed on the
  Light keyboard. There is no save button: every keystroke is kept on the phone and sent to the hub. **DONE** or back
  returns to the list.
- **Links and mentions:** `[[` and part of a post's name offers your posts above the keyboard, and `@` the people you
  follow on Bluesky and Mastodon, read from the networks' public APIs once a day. Both are kept on the phone. Closing
  the brackets on a post's exact name links it, too.
- **Voice typing:** tap the keyboard's microphone key and talk; the words appear at the cursor as they're recognized,
  and reach your other devices like typing. Tap it again to stop. It runs on the phone with no network, using
  [Moonshine](https://github.com/moonshine-ai/moonshine) Small Streaming (English). The first time, LightOS asks for
  the microphone, and the tool takes a few seconds to copy the model out.
- **With the phone locked:** voice typing goes on when you press the power button. The lock screen shows the draft
  the way it shows a podcast: **Listening** over its title, with pause, and once paused, stop and play. Tap the title
  to go back to the draft. When you aren't talking, a draft you left open shows as **Continue editing**, with stop to
  take it off the lock screen. The screen stays on while voice typing listens, and it pauses after ten minutes without
  a word.
- **Offline:** edits stay on the phone and merge when the hub can be reached again. The editor's heading says
  "offline" while it can't reach the hub.

Each change writes only its own part of the draft, so its fields and pictures stay as the other apps wrote them.

Typing uses the Light keyboard built into the SDK rather than the keyboard app, because only that one hands each
keystroke to the tool as it is typed. Neither keyboard offers dictation to tools (LightOS keeps its own for its own
apps), so the tool brings its own: the Light SDK's microphone capture feeds Moonshine's streaming recognizer. The
model (about 140 MB, listed in `moonshine-model.txt`) is downloaded by `build.sh` and bundled into the APK, which makes
it about 220 MB.

LightOS's lock screen shows only media sessions, so the draft is published as one. LightOS chooses the buttons (stop
appears once it's paused) and hides the two lines of text when **Audio Details** is off in its Home Screen settings.
Android silences the microphone behind the lock screen unless the app runs a foreground service of the microphone
type. The Light SDK has neither a way to ask for that service nor one for a session without playback, and it forbids
both in a tool's own sources, so they live in a separate Android module, `voice/`. That's another reason this build is
for sideloading only. A draft's title, or its first words, can be read on the lock screen.

## Signing in

The tool needs your hub's address and a token your site makes with the `create` and `update` scopes (on your
site's account page, **Make token**). `create` syncs and posts drafts; `update` reads and edits the posts on your site. The hub checks the token with your site, as it does for the other apps. Tokens last as long as your
site says (30 days by default), so make a new one when the tool says the hub didn't accept it.

From a computer, with the phone's Tool Manager open: choose **Otso Drafts**, then **Sign in**, paste the address and
the token, and press **Sign in**. The tool reads the form, keeps the token in its private files and deletes the form's
file. You can also type both on the phone under the gear on the list.

## Building

```sh
./build.sh
```

`build.sh` checks out the Light SDK at the commit in `light-sdk.commit` under `build/light-sdk`, puts `tool/` in
place, adds the Android app's `core` module (the drafts hub client, used as it is), Automerge and Moonshine with its voice
model (downloaded once into `build/moonshine`), runs the unit tests,
and writes `build/otso-drafts-debug.apk`. It needs JDK 17 and the Android SDK (`ANDROID_HOME`). The APK is signed
with the Light SDK's development key.

To update the SDK, change `light-sdk.commit` and run the build again.

## Installing

Follow Light's [sideloading guide](https://github.com/lightphone/light-sdk/tree/main/docs/sideloading). In short,
with developer mode on for the phone in the Light dashboard and the phone plugged into the computer:

1. Open **Settings → Developer → Tool Manager** on the phone and the `.local` address it shows in a browser on the
   computer, with the pairing code.
2. Under **Developer → Developer Keys**, upload a text file holding the SDK development key's SHA-256 fingerprint
   (the SDK's [`light_debug_signing_key.txt`](https://github.com/lightphone/light-sdk/blob/main/docs/sideloading/light_debug_signing_key.txt)).
3. Either upload `build/otso-drafts-debug.apk` under **Developer → Upload Tools**, or upload a key under
   **Developer → Authentication** (`openssl rand -hex 32`) and let Gradle install it:

   ```sh
   ./build.sh :tool:uploadTool -Pdevice.ip=<the phone's IP> -Pdevice.token=<that key>
   ```

Raise `versionCode` in `tool/lighttool.toml` for each new build you install over an older one. For a
new `versionName`, also add its notes to `tool/src/main/resources/release-notes.md`: they open once after an update, and
`build.sh` stops if they're missing.

## Code

- `tool/src/main/kotlin/run/otso/lightphone/`: `DraftText` reads and writes the title and text of a draft's
  Automerge document, `DraftStore` keeps the documents and runs sync rounds with the hub, `LiveEditor` is the live
  editing socket, `SitePosts` keeps the site's posts,
  `Otso` holds the sign-in and the lists, `Screens` has the drafts list and sign-in screens, `PostScreens` the posts, `Editor` the
  editor, `TagsScreen` a draft's tags, `Dictation` runs the microphone into the speech recognizer, and `DictationText` places what it hears in the
  text.
- `tool/src/test/`: unit tests, run by `./build.sh`.
- `tool/otso.gradle.kts.part`: added to the end of the SDK's own `tool/build.gradle.kts` by `build.sh`.
