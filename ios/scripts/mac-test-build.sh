#!/bin/sh
# The Mac app without a certificate (no Keychain), for the tests and scripts/mac-drive.sh: build, or test.
set -eu
cd "$(dirname "$0")/.."
mkdir -p build
xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -destination 'platform=macOS,variant=Mac Catalyst,arch=arm64' \
  -derivedDataPath build/dd "${@:-build}" CODE_SIGN_IDENTITY=- GJETR_MAC_ENTITLEMENTS= > build/mac.log 2>&1 && RC=0 || RC=$?
grep -E 'error:|Executed|\*\* ' build/mac.log | sort -u
exit $RC
