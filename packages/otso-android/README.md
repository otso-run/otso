# Otso for Android

The Android version of the Otso app, built to match the [iOS app](../otso-ios/README.md) feature for feature. It has been built in CI but not yet run on a device.

- Sign in with your website through IndieAuth in the browser, or with an access token. Tokens are encrypted with an Android Keystore key.
- Every post type the iOS app has: notes, photos, replies, articles (Markdown styled as you type, or rich HTML), bookmarks, likes, reposts, code, events, reviews, itineraries, weight and exercise.
- Photos from the library or camera with descriptions, the media endpoint, location, tags, slug, date, visibility, channels, drafts on the server, syndication targets, and a view of the request body.
- Drafts kept on the device, listed newest first, by title, or in your own order, which syncs through the drafts hub. Hold a draft to tag it or move it to the top, and tap tags to filter by them. The app opens on the Drafts tab, with only drafts; the Posts tab has them above the site's posts. Hold the new-post button to choose a type. Posts sync to the device for browsing, search, editing and deleting.
- Voice notes transcribed while you speak. Keeping the recording too needs Android 13 or later to transcribe at the same time.
- Drafts on GitHub, with device-flow sign-in or a token.
- A share sheet for links, text and images, launcher shortcuts for a new note, a voice note and recent drafts, and the same `otso://` links as iOS.

## Layout

- `core/`: plain Kotlin with no Android dependencies, ported from the iOS `OtsoKit` package. Models, payloads, the Micropub client, the post library and feeds, IndieAuth, GitHub drafts and Markdown styling. Unit tests run on any JVM.
- `app/`: the Android app. Jetpack Compose with Material 3, using the wallpaper's colors on Android 12 and later. Minimum Android 8.0 (API 26).

## Build

Open this folder in Android Studio, or from the command line with JDK 17 and the Android SDK installed:

```sh
./gradlew :core:test          # unit tests, no Android SDK needed
./gradlew :app:assembleDebug  # app/build/outputs/apk/debug/
./gradlew :app:installDebug   # onto a connected device or emulator
```

Raise `versionCode` in `app/build.gradle.kts` for each new build you install over an older one.

CI runs both on every pull request that touches `packages/otso-android/` and uploads the debug APK.

## Published builds

Every change to this folder on `main` is also published as a signed build, a [GitHub release](https://github.com/otso-run/otso/releases) named "Otso for Android 0.3.*n*", where 0.3 is the newest version in `app/src/main/assets/release-notes.md` (shown once in the app after an update) and *n* is the workflow's run number and the `versionCode`. [Obtainium](https://obtainium.imranr.dev/) installs those and keeps them up to date: [the Android page](https://www.otso.run/reference/apps/android/#install-and-get-updates) has the steps. To publish `main` again without a change, run the Android workflow by hand.

The workflow signs with two secrets in the repository's `android-release` environment, which only `main` can use: `OTSO_ANDROID_KEYSTORE_BASE64` (a PKCS#12 file whose key has the alias `otso`) and `OTSO_ANDROID_KEYSTORE_PASSWORD`, and publishes nothing when they aren't set, as in a fork. Android only updates an app with a build signed by the same key, so keep a copy of the key: if it's lost, everyone has to uninstall first. A debug APK from a pull request has a different key each time, so it doesn't install over a published build.

To make the same build here, set `OTSO_ANDROID_KEYSTORE` (the path) and `OTSO_ANDROID_KEYSTORE_PASSWORD` and run `./gradlew :app:assemblePreview -PotsoBuildNumber=3`.

The IndieAuth client ID defaults to the same page as iOS, and the GitHub OAuth client ID defaults to Otso's own app. Override them with `-PotsoClientId=…` and `-PotsoGitHubClientId=…` (an empty GitHub ID leaves token sign-in only).

## Differences from iOS

- Locations show coordinates with a link to the maps app instead of an inline map, and itinerary legs have no place search.
- Dates keep the time zone they were written in, or use the device's. There is no time zone picker.
- The rich HTML editor is a WebView, so the HTML it saves is the browser's own.
- Voice recordings are attached as WAV.

## Credits

Based on the features of [Aaron Parecki’s Quill](https://github.com/aaronpk/Quill), Apache License 2.0. No Quill code or artwork is included. See [`NOTICE`](../../NOTICE).
