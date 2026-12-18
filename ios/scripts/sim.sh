#!/bin/sh
# Builds the app for a simulator, installs it and launches it paired with ENDPOINT (unattended runs).
#   ios/scripts/sim.sh <udid> [extra launch args...]   with ENDPOINT set, or ~/scratch/ios-v1/pair-sim.json
set -eu
cd "$(dirname "$0")/.."
UDID=$1; shift
ENDPOINT=${ENDPOINT:-$(python3 -c "import json,os;print(json.load(open(os.path.expanduser('~/scratch/ios-v1/pair-sim.json')))['endpoint'])")}
BUNDLE=dev.kaupang.gjetr
xcrun simctl boot "$UDID" 2>/dev/null || true
xcrun simctl bootstatus "$UDID" -b >/dev/null
xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -destination "platform=iOS Simulator,id=$UDID" -derivedDataPath build/dd build CODE_SIGN_IDENTITY=- -quiet
APP=build/dd/Build/Products/Debug-iphonesimulator/Gjetr.app
xcrun simctl install "$UDID" "$APP"
xcrun simctl privacy "$UDID" grant microphone "$BUNDLE" || true
xcrun simctl terminate "$UDID" "$BUNDLE" 2>/dev/null || true
xcrun simctl launch "$UDID" "$BUNDLE" -GjetrEndpoint "$ENDPOINT" -GjetrNoNotificationPrompt YES "$@"
