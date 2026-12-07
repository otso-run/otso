#!/bin/zsh
# Archives a Release build of Otso (app, share extension and widget) and uploads it to App Store Connect for TestFlight.
#
# Needs, all kept outside the repository:
#   - Config/Signing.local.xcconfig with your DEVELOPMENT_TEAM (see Signing.local.example.xcconfig)
#   - an App Store Connect API key (App Store Connect → Users and Access → Integrations, App Manager role),
#     saved as ~/.appstoreconnect/private_keys/AuthKey_<KEY_ID>.p8
#   - ASC_KEY_ID and ASC_ISSUER_ID in the environment (ASC_KEY_PATH overrides where the key is read from)
#   - an app record in App Store Connect for your bundle ID
#
# The build number is the current UTC date and time (YYYYMMDD.HHMM), so every upload is higher than the last.
# Usage: ASC_KEY_ID=... ASC_ISSUER_ID=... scripts/testflight.sh [BUILD_NUMBER]
set -euo pipefail

task_root="$(cd -- "$(dirname -- "$0")/.." && pwd)"
: "${ASC_KEY_ID:?Set ASC_KEY_ID to your App Store Connect API key ID}"
: "${ASC_ISSUER_ID:?Set ASC_ISSUER_ID to your App Store Connect issuer ID}"
task_key="${ASC_KEY_PATH:-$HOME/.appstoreconnect/private_keys/AuthKey_${ASC_KEY_ID}.p8}"
[[ -f "$task_key" ]] || { print -u2 "No API key at $task_key"; exit 1; }
[[ -f "$task_root/Config/Signing.local.xcconfig" ]] || { print -u2 "Create Config/Signing.local.xcconfig with your DEVELOPMENT_TEAM first"; exit 1; }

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

print "Uploading build $task_build to App Store Connect"
xcodebuild -exportArchive -archivePath "$task_archive" -exportOptionsPlist "$task_dir/ExportOptions.plist" \
  -exportPath "$task_dir/export" "${task_auth[@]}"
print "Uploaded build $task_build. It shows up in TestFlight once App Store Connect has processed it, usually within half an hour."
