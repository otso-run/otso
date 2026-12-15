#!/usr/bin/env bash
# Builds Otso Drafts for the Light Phone III.
#
# Light tools are built inside a checkout of the Light SDK (github.com/lightphone/light-sdk), from its `tool` module.
# This script checks out the commit in light-sdk.commit under build/light-sdk, puts this package's tool in place,
# adds the Otso Android app's core module (the drafts hub client) and Automerge, and runs Gradle there.
#
#   ./build.sh                       unit tests and the debug APK (build/otso-drafts-debug.apk)
#   ./build.sh :tool:uploadTool -Pdevice.ip=... -Pdevice.token=...   also installs it through the Tool Manager
#
# Any arguments replace the default Gradle tasks. Needs JDK 17 and the Android SDK (ANDROID_HOME, or sdk.dir in
# build/light-sdk/local.properties).
#
# This build is for sideloading. Automerge isn't on the Light SDK's list of allowed libraries, so this script adds it
# to the local copy of that list; Light's own build service would refuse the tool.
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
cat "$here/tool/otso.gradle.kts.part" >> "$sdk/tool/build.gradle.kts"

# The drafts hub client from the Android app, used as it is.
cat >> "$sdk/settings.gradle.kts" <<SETTINGS

include(":otso-core")
project(":otso-core").projectDir = file("$repo/packages/otso-android/core")
SETTINGS

# The libraries it needs, at the Android app's versions.
catalog="$sdk/gradle/libs.versions.toml"
versions="$repo/packages/otso-android/gradle/libs.versions.toml"
version() { sed -n "s/^$1 = \"\(.*\)\"$/\1/p" "$versions" | head -1; }
awk -v am="$(version automerge)" -v ok="$(version okhttp)" -v ju="$(version junit)" '
  { print }
  /^\[libraries\]$/ {
    print "automerge = { module = \"org.automerge:automerge\", version = \"" am "\" }"
    print "automerge-android = { module = \"org.automerge:androidnative\", version = \"" am "\" }"
    print "okhttp = { module = \"com.squareup.okhttp3:okhttp\", version = \"" ok "\" }"
    print "junit = { module = \"junit:junit\", version = \"" ju "\" }"
  }' "$catalog" > "$catalog.tmp" && mv "$catalog.tmp" "$catalog"
echo "org.automerge" >> "$sdk/plugin/src/main/resources/com/thelightphone/plugin/allowed-dependencies.txt"

tasks=("$@")
if [ ${#tasks[@]} -eq 0 ]; then tasks=(:tool:testDebugUnitTest :tool:assembleDebug); fi
(cd "$sdk" && ./gradlew -DlightSdk.toolOnly=true --console=plain "${tasks[@]}")

apk="$(ls "$sdk"/tool/build/outputs/apk/debug/*.apk 2>/dev/null | head -1 || true)"
if [ -n "$apk" ]; then
  cp "$apk" "$here/build/otso-drafts-debug.apk"
  echo "APK: $here/build/otso-drafts-debug.apk"
fi
