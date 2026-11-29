#!/bin/zsh
# Builds the Mac app (Mac Catalyst) and opens it. Needs DEVELOPMENT_TEAM in Config/Signing.local.xcconfig.
set -euo pipefail

task_build_dir="${1:-/private/tmp/otso-mac-build}"
task_root="$(cd -- "$(dirname -- "$0")/.." && pwd)"

xcodebuild -project "$task_root/Otso.xcodeproj" \
  -scheme Otso -configuration Debug \
  -destination 'platform=macOS,variant=Mac Catalyst' -derivedDataPath "$task_build_dir" \
  -allowProvisioningUpdates build

open "$task_build_dir/Build/Products/Debug-maccatalyst/Otso.app"
