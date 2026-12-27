#!/usr/bin/env bash
# Builds Otso Drafts for the Light Phone III.
#
# Light tools are built inside a checkout of the Light SDK (github.com/lightphone/light-sdk), from its `tool` module.
# This script checks out the commit in light-sdk.commit under build/light-sdk, puts this package's tool in place,
# adds the Otso Android app's core module (the drafts hub client), the libraries it uses (Automerge, commonmark, jsoup)
# and the Moonshine speech recognizer with its model (moonshine-model.txt, about 140 MB, downloaded once into
# build/moonshine), and runs Gradle there.
#
#   ./build.sh                       unit tests and the debug APK (build/otso-drafts-debug.apk)
#   ./build.sh :tool:uploadTool -Pdevice.ip=... -Pdevice.token=...   also installs it through the Tool Manager
#   OTSO_EMULATOR=1 ./build.sh       a build for the SDK's LightOS emulator app (build/otso-drafts-emulator.apk), see
#                                    the SDK's docs/system_app
#
# Any arguments replace the default Gradle tasks. Needs JDK 17 and the Android SDK (ANDROID_HOME, or sdk.dir in
# build/light-sdk/local.properties).
#
# This build is for sideloading. Those libraries aren't on the Light SDK's list of allowed ones, so this
# script adds them to the local copy of that list; Light's own build service would refuse the tool.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
commit="$(tr -d '[:space:]' < "$here/light-sdk.commit")"
sdk="$here/build/light-sdk"

if [ ! -d "$sdk/.git" ]; then
  mkdir -p "$here/build"
  git clone --quiet https://github.com/lightphone/light-sdk "$sdk"
fi
if ! git -C "$sdk" cat-file -e "$commit^{commit}" 2>/dev/null; then
  git -C "$sdk" fetch --quiet origin
fi
git -C "$sdk" checkout --quiet --force "$commit"
git -C "$sdk" clean -fdq -e local.properties -e .gradle -e build -e tool/build
if [ -n "${ANDROID_HOME:-}" ] && [ ! -f "$sdk/local.properties" ]; then
  echo "sdk.dir=$ANDROID_HOME" > "$sdk/local.properties"
fi

# The tool: this package's sources and metadata, and the SDK's own build script with Otso's additions.
rm -rf "$sdk/tool/src"
cp -R "$here/tool/src" "$sdk/tool/src"
cp "$here/tool/lighttool.toml" "$sdk/tool/lighttool.toml"

# The version and build time that Settings shows. The version's notes open once after an update, so it must have some.
version_name="$(sed -n 's/^versionName = "\(.*\)"$/\1/p' "$here/tool/lighttool.toml")"
newest_notes="$(sed -n 's/^## //p' "$here/tool/src/main/resources/release-notes.md" | head -1)"
if [ "$version_name" != "$newest_notes" ]; then
  echo "lighttool.toml says version $version_name, but the newest in release-notes.md is $newest_notes" >&2
  exit 1
fi
cat > "$sdk/tool/src/main/kotlin/run/otso/lightphone/BuildInfo.kt" <<KOTLIN
package run.otso.lightphone

/** Written by build.sh. */
object BuildInfo {
    const val VERSION = "$version_name"
    /** Seconds since 1970. */
    const val BUILT_AT = $(date +%s)L
}
KOTLIN

flags=(-DlightSdk.toolOnly=true)
output="otso-drafts-debug.apk"
if [ -n "${OTSO_EMULATOR:-}" ]; then
  sed -i.bak 's/^serverPackage = .*/serverPackage = "com.thelightphone.sdk.emulator"/' "$sdk/tool/lighttool.toml" && rm -f "$sdk/tool/lighttool.toml.bak"
  flags+=(-DlightSdk.allowAltServerPackage=true)
  output="otso-drafts-emulator.apk"
fi
cat "$here/tool/otso.gradle.kts.part" >> "$sdk/tool/build.gradle.kts"

# The voice typing model, as Java resources the tool copies out on first use.
model_url="$(sed -n 's/^url //p' "$here/moonshine-model.txt")"
model_dir="$here/build/moonshine/$(basename "$(dirname "$model_url")")-$(basename "$model_url")"
resources="$sdk/tool/src/main/resources/moonshine/$(basename "$(dirname "$model_url")")"
mkdir -p "$model_dir" "$resources"
grep -Ev '^(#|url |moonshine |$)' "$here/moonshine-model.txt" | while read -r name size; do
  file="$model_dir/$name"
  if [ ! -f "$file" ] || [ "$(wc -c < "$file" | tr -d ' ')" != "$size" ]; then
    curl -fsSL --retry 3 -o "$file.part" "$model_url/$name"
    [ "$(wc -c < "$file.part" | tr -d ' ')" = "$size" ] || { echo "moonshine: $name isn't $size bytes" >&2; exit 1; }
    mv "$file.part" "$file"
  fi
  cp "$file" "$resources/$name"
done

# The drafts hub client from the Android app, used as it is.
cat >> "$sdk/settings.gradle.kts" <<SETTINGS

include(":otso-core")
project(":otso-core").projectDir = file("$repo/packages/otso-android/core")
SETTINGS

# The libraries it needs, at the Android app's versions.
catalog="$sdk/gradle/libs.versions.toml"
versions="$repo/packages/otso-android/gradle/libs.versions.toml"
version() { sed -n "s/^$1 = \"\(.*\)\"$/\1/p" "$versions" | head -1; }
awk -v am="$(version automerge)" -v ok="$(version okhttp)" -v ju="$(version junit)" -v cm="$(version commonmark)" -v js="$(version jsoup)" -v ms="$(sed -n 's/^moonshine //p' "$here/moonshine-model.txt")" '
  { print }
  /^\[libraries\]$/ {
    print "moonshine-voice = { module = \"ai.moonshine:moonshine-voice\", version = \"" ms "\" }"
    print "automerge = { module = \"org.automerge:automerge\", version = \"" am "\" }"
    print "automerge-android = { module = \"org.automerge:androidnative\", version = \"" am "\" }"
    print "okhttp = { module = \"com.squareup.okhttp3:okhttp\", version = \"" ok "\" }"
    print "commonmark = { module = \"org.commonmark:commonmark\", version = \"" cm "\" }"
    print "commonmark-tables = { module = \"org.commonmark:commonmark-ext-gfm-tables\", version = \"" cm "\" }"
    print "commonmark-strikethrough = { module = \"org.commonmark:commonmark-ext-gfm-strikethrough\", version = \"" cm "\" }"
    print "commonmark-tasks = { module = \"org.commonmark:commonmark-ext-task-list-items\", version = \"" cm "\" }"
    print "jsoup = { module = \"org.jsoup:jsoup\", version = \"" js "\" }"
    print "junit = { module = \"junit:junit\", version = \"" ju "\" }"
  }' "$catalog" > "$catalog.tmp" && mv "$catalog.tmp" "$catalog"
printf 'org.automerge\nai.moonshine\norg.commonmark\norg.jsoup\n' >> "$sdk/plugin/src/main/resources/com/thelightphone/plugin/allowed-dependencies.txt"

tasks=("$@")
if [ ${#tasks[@]} -eq 0 ]; then tasks=(:tool:testDebugUnitTest :tool:assembleDebug); fi
(cd "$sdk" && ./gradlew "${flags[@]}" --console=plain "${tasks[@]}")

apk="$(ls "$sdk"/tool/build/outputs/apk/debug/*.apk 2>/dev/null | head -1 || true)"
if [ -n "$apk" ]; then
  cp "$apk" "$here/build/$output"
  echo "APK: $here/build/$output"
fi
