# Otso for iPhone, iPad and Mac

A Micropub client for iPhone, iPad and Mac. Sign in with your own website and post to it. Based on the features of [Aaron Parecki’s Quill](https://github.com/aaronpk/Quill). iOS 17 or later; Liquid Glass on iOS 26 and 27.

This app started as Quill Native and moved into the Otso monorepo in November 2026. It is not in the App Store yet: build it from source.

More on the [website](https://www.otso.run/reference/apps/ios/).

## Use

Enter your domain and tap **Sign In**. The app finds your site’s IndieAuth and Micropub endpoints and signs in through the system browser. A site that only issues tokens can use **Use an Access Token** instead.

- The app opens on **Drafts**, with only your drafts. **Posts** has them above everything on your site.
- Tap the compose button for an article. Touch and hold it for another post type (note and photo come next, the rest are under **More**), or change the type from the title of an open post.
- Closing a post keeps it as a draft. Closing an empty one leaves nothing behind.
- The menu beside **Drafts** lists them newest first, by title, or in your own order: hold a draft and drag it. The order syncs through the drafts hub. Hold a draft for **Tags** and **Move to Top**, and tap tags above the list to filter by them.
- The bar above the keyboard adds photos and location and opens Details: tags, slug, date, visibility, and the exact Micropub request.
- **Posts** lists everything on your site, downloaded with Micropub `q=source` and kept on the device for search. Sites without listing fall back to their feed, which usually holds only recent posts.
- Tap a post to edit it. Swipe for **See on Web**, **Edit** and **Delete**. Updates send only what changed. Events, reviews and other structured posts open on the web.
- **Settings → Post Types** hides types you don't use from the new-post menu and the list. **Markdown** writes posts as Markdown, sent as plain text with `p3k-content-type: text/markdown` (a Quill convention, since Micropub itself only defines text and HTML).

- **Settings → Drafts on GitHub** keeps a copy of every draft in a GitHub repository you choose. Each save writes the draft as a Markdown file with front matter, with its photos and recordings in `media/`; publishing or deleting a draft removes it. This is a backup, not publishing. In a public repository anyone can read the drafts, so the app asks first.

Post types: note, photo, reply and RSVP, article, bookmark, like, repost, event, review, itinerary, code, weight, exercise.

Also: a share extension that saves text, links and images as drafts; Shortcuts actions (**New Note**, **New Bookmark**, **Open Draft**); and links such as `otso://reply?reply=https%3A%2F%2Fexample.com%2Fpost`.

## Build

Everything here lives in `packages/otso-ios/`; run the commands below from that folder. Open `Otso.xcodeproj`, choose the `Otso` scheme, and run. The only package is Apple’s [swift-markdown](https://github.com/swiftlang/swift-markdown), which the article editor uses to style Markdown as you type.

For a device, copy `Config/Signing.local.example.xcconfig` to `Config/Signing.local.xcconfig` and set your team ID. Use your own bundle IDs and App Group, and change `SharedStorage.group` and both entitlement files to match. Then:

```sh
./scripts/install_on_device.sh YOUR_DEVICE_ID
```

### TestFlight

`scripts/testflight.sh` archives a Release build and uploads it to App Store Connect, where it shows up in TestFlight. It needs your team in `Config/Signing.local.xcconfig`, an app record for your bundle ID in App Store Connect, and an App Store Connect API key (App Store Connect → Users and Access → Integrations) saved as `~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8`:

```sh
ASC_KEY_ID=YOUR_KEY_ID ASC_ISSUER_ID=YOUR_ISSUER_ID ./scripts/testflight.sh
```

To run just `./scripts/testflight.sh`, keep those values in `~/.appstoreconnect/otso-testflight.env`, one per line, and the script reads them from there:

```sh
ASC_KEY_ID=YOUR_KEY_ID
ASC_ISSUER_ID=YOUR_ISSUER_ID
# Optional: sign the upload with this keychain only
OTSO_UPLOAD_KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"
```

Set `OTSO_UPLOAD_KEYCHAIN` if Xcode picks a distribution certificate from another, locked keychain and the upload fails. While the upload runs, your keychain search list is only that keychain; the script puts the list back when it ends, also after an error or Control-C. Without it, the script leaves the list alone.

Each upload's build number is the date and time it was made (`20261205.1830`), so it is always higher than the last. The version is the newest one in `Otso/ReleaseNotes.md`, whose notes open once in the app after an update; run `python3 scripts/generate_project.py` after adding one.

### Mac

The same target runs on the Mac through Mac Catalyst (macOS 14 or later), with the share extension and the widget. Set your team in `Config/Signing.local.xcconfig` as above, then choose **My Mac** in Xcode, or:

```sh
./scripts/run_on_mac.sh
```

On the Mac the app is sandboxed (`Config/*-mac.entitlements`), and there is no camera button in the composer or QR code to scan. To pair with Otso Search on the same Mac, run `otso pair --open` in Terminal, which opens the app to connect. With Otso Search on another Mac, run `otso pair` there and paste the link in **Settings → Otso Server**.

After adding source files, regenerate the project with `python3 scripts/generate_project.py`.

## IndieAuth client ID

IndieAuth identifies an app by a public URL that lists its redirect address. This app uses `https://www.otso.run/app/`, which the otso.run site serves from [`packages/otso.run/src/content/docs/app.mdx`](../otso.run/src/content/docs/app.mdx).

A fork should host its own copy and set `OTSO_CLIENT_ID` in `Config/Signing.local.xcconfig`:

```
OTSO_CLIENT_ID = https:/$()/example.com/otso/
```

The page must contain `<link rel="redirect_uri" href="otso://oauth">`.

## GitHub sign-in

Drafts on GitHub signs in with GitHub’s [device flow](https://docs.github.com/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow), which needs only a public client ID and no secret. The project ships the client ID of Otso's own OAuth app in `Config/Signing.xcconfig`. A fork can create its own (GitHub **Settings → Developer settings → OAuth Apps**), tick **Enable Device Flow**, and set its client ID in `Config/Signing.local.xcconfig`:

```
OTSO_GITHUB_CLIENT_ID = Ov23li...
```

Set it to empty there to offer only a personal access token. A fine-grained token with read and write access to **Contents** on one repository is the narrowest choice.

## Test

```sh
swift test --package-path OtsoKit
```

UI tests run on the `Otso` scheme against a local fixture, which they sign in to automatically. Start it first:

```sh
python3 scripts/fixture_server.py
```

It listens on `127.0.0.1:8765` only and accepts only the made-up `fixture-token`. The `--fixture`, `--route URL` and `--dark` launch arguments exist in debug builds only.

## Data

Tokens stay in the device Keychain. Drafts and their photos stay in the app’s App Group container. Nothing is sent anywhere except your own site, pages you ask it to preview, and, if you turn on Drafts on GitHub, the repository you choose. The GitHub token is in the Keychain too.

## Credits

Quill is by Aaron Parecki and contributors, Apache License 2.0. This is a new native implementation of compatible Micropub requests, and contains no Quill code or artwork. See [`NOTICE`](../../NOTICE) and [`LICENSE`](../../LICENSE). Design notes are in [DESIGN.md](DESIGN.md).
