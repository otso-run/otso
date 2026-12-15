# Otso Drafts for the Light Phone III

A small tool for the Light Phone III that writes and edits your Otso drafts, and nothing else. Drafts sync through
your drafts hub (`packages/otso-drafts-hub`), live while one is open: words typed on the phone show up on the other
devices with the draft open as they're typed, and theirs appear on the phone.

It's built with the [Light SDK](https://github.com/lightphone/light-sdk) and meant to be sideloaded. Light's own
build service wouldn't take it, because it uses Automerge, which isn't on the SDK's list of allowed libraries.

## What it does

- **Drafts:** every draft on the hub, newest first. Tap one to open it, or **NEW** to start one.
- **Editing:** the draft's title sits in the top bar (tap it to edit) and its text below in reading size, typed on the
  Light keyboard. There is no save button: every keystroke is kept on the phone and sent to the hub. **DONE** or back
  returns to the list.
- **Voice typing:** the keyboard's microphone key (shown when LightOS has voice typing on) opens the same full-screen
  text entry the title uses, with the draft's text. Whether LightOS offers dictation there for tools is untested. What you dictate there goes into the draft when it closes, merged with
  anything other devices typed meanwhile.
- **Offline:** edits stay on the phone and merge when the hub can be reached again. The editor's heading says
  "offline" while it can't reach the hub.

Only the title and the text are edited here. The rest of a draft (its type, tags, fields, pictures and social text)
is left as the other apps wrote it, and published posts are made from the other apps.

Typing uses the Light keyboard built into the SDK rather than the keyboard app, because only that one hands each
keystroke to the tool as it is typed. The SDK's built-in keyboard has no dictation, which is why voice typing goes
through the keyboard app.

## Signing in

The tool needs your hub's address and a token your site makes with the `create` scope (on your site's account page,
**Make token**). The hub checks the token with your site, as it does for the other apps. Tokens last as long as your
site says (30 days by default), so make a new one when the tool says the hub didn't accept it.

From a computer, with the phone's Tool Manager open: choose **Otso Drafts**, then **Sign in**, paste the address and
the token, and press **Sign in**. The tool reads the form, keeps the token in its private files and deletes the form's
file. You can also type both on the phone under the gear on the list.

## Building

```sh
./build.sh
```

`build.sh` checks out the Light SDK at the commit in `light-sdk.commit` under `build/light-sdk`, puts `tool/` in
place, adds the Android app's `core` module (the drafts hub client, used as it is) and Automerge, runs the unit tests,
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

Raise `versionCode` in `tool/lighttool.toml` for each new build you install over an older one.

## Code

- `tool/src/main/kotlin/run/otso/lightphone/`: `DraftText` reads and writes the title and text of a draft's
  Automerge document, `DraftStore` keeps the documents and runs sync rounds with the hub, `LiveEditor` is the live
  editing socket, `Otso` holds the sign-in and the list, and `Screens` has the list, editor and sign-in screens.
- `tool/src/test/`: unit tests, run by `./build.sh`.
- `tool/otso.gradle.kts.part`: added to the end of the SDK's own `tool/build.gradle.kts` by `build.sh`.
