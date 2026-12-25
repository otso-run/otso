#!/bin/zsh
# Archives a Release build of Otso (app, share extension and widget) and uploads it to App Store Connect for TestFlight.
#
# Needs, all kept outside the repository:
#   - Config/Signing.local.xcconfig with your DEVELOPMENT_TEAM (see Signing.local.example.xcconfig)
#   - an App Store Connect API key (App Store Connect → Users and Access → Integrations, App Manager role),
#     saved as ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8
#   - ASC_KEY_ID and ASC_ISSUER_ID, in the environment or in ~/.appstoreconnect/otso-testflight.env, a file of
#     NAME=value lines (OTSO_TESTFLIGHT_ENV overrides its path, ASC_KEY_PATH where the key is read from). The
#     environment wins over the file
#   - an app record in App Store Connect for your bundle ID
#
# Optional: OTSO_UPLOAD_KEYCHAIN, in either place (empty turns it off), is the one keychain to sign the upload with. Xcode can pick a
# distribution certificate from another, locked keychain and fail; with this set, your keychain search list is only
# this keychain while the upload runs, and is put back afterwards. Without it, the list is never touched.
#
# The build number is the current UTC date and time (YYYYMMDD.HHMM), so every upload is higher than the last.
# Usage: scripts/testflight.sh [BUILD_NUMBER]
set -euo pipefail

task_root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
task_env="${OTSO_TESTFLIGHT_ENV:-$HOME/.appstoreconnect/otso-testflight.env}"
if [[ -f "$task_env" ]]; then
  # What is set in the environment already wins over the file.
  typeset -A task_given
  for task_name in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH OTSO_UPLOAD_KEYCHAIN; do
    (( ${(P)+task_name} )) && task_given[$task_name]="${(P)task_name}"
  done
  source "$task_env"
  for task_name in "${(@k)task_given}"; do typeset -g "$task_name=${task_given[$task_name]}"; done
fi
: "${ASC_KEY_ID:?Set ASC_KEY_ID to your App Store Connect API key ID}"
: "${ASC_ISSUER_ID:?Set ASC_ISSUER_ID to your App Store Connect issuer ID}"
task_key="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
[[ -f "$task_key" ]] || { print -u2 "No API key at $task_key"; exit 1; }
[[ -f "$task_root/Config/Signing.local.xcconfig" ]] || { print -u2 "Create Config/Signing.local.xcconfig with your DEVELOPMENT_TEAM first"; exit 1; }
task_keychain="${OTSO_UPLOAD_KEYCHAIN:-}"
[[ -z "$task_keychain" || -f "$task_keychain" ]] || { print -u2 "No keychain at $task_keychain (OTSO_UPLOAD_KEYCHAIN)"; exit 1; }

# The user's keychain search list, one path per element: `security` prints each in quotes on its own line.
keychain_list() {
  task_listed=("${(@f)$(security list-keychains -d user)}")
  task_listed=("${(@)task_listed##[[:space:]]#\"}")
  task_listed=("${(@)task_listed%\"}")
}
task_saved=()
restore_keychains() {
  (( ${#task_saved} )) || return 0
  if security list-keychains -d user -s "${task_saved[@]}"; then
    task_saved=()
    print "Put your keychain search list back"
  else
    print -u2 "Couldn't put your keychain search list back. Run: security list-keychains -d user -s ${(j: :)${(@q)task_saved}}"
  fi
}

task_build="${1:-$(date -u +%Y%m%d.%H%M)}"
task_dir="$(mktemp -d /private/tmp/otso-testflight.XXXXXX)"
task_archive="$task_dir/Otso.xcarchive"
task_auth=(-allowProvisioningUpdates -authenticationKeyPath "$task_key" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")

print "Archiving build $task_build into $task_dir"
xcodebuild -project "$task_root/Otso.xcodeproj" -scheme Otso -configuration Release \
  -destination 'generic/platform=iOS' -archivePath "$task_archive" \
  CURRENT_PROJECT_VERSION="$task_build" "${task_auth[@]}" archive

cat > "$task_dir/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>method</key><string>app-store-connect</string>
<key>destination</key><string>upload</string>
<key>signingStyle</key><string>automatic</string>
<key>manageAppVersionAndBuildNumber</key><false/>
<key>uploadSymbols</key><true/>
</dict></plist>
PLIST

if [[ -n "$task_keychain" ]]; then
  setopt extended_glob
  keychain_list
  # Nothing to change, or to put back, when it is the only one already.
  if [[ "${(j:|:)task_listed}" != "$task_keychain" ]]; then
    [[ -n "${task_listed[1]:-}" ]] || { print -u2 "Couldn't read your keychain search list, so nothing was uploaded"; exit 1; }
    trap restore_keychains EXIT
    trap 'exit 130' INT TERM HUP
    task_saved=("${task_listed[@]}")
    security list-keychains -d user -s "$task_keychain"
  fi
fi

print "Uploading build $task_build to App Store Connect"
xcodebuild -exportArchive -archivePath "$task_archive" -exportOptionsPlist "$task_dir/ExportOptions.plist" \
  -exportPath "$task_dir/export" "${task_auth[@]}"
print "Uploaded build $task_build. It shows up in TestFlight once App Store Connect has processed it, usually within half an hour."
