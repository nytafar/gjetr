#!/bin/zsh
# Builds Gjetr for this Mac (Mac Catalyst), signed with your Apple ID's team, puts it in
# /Applications and starts it.
#
# Once, by hand: Xcode → Settings → Accounts → + → Apple ID, as for the iPad (README.md, "On the iPad", step 1).
# The Keychain needs a provisioning profile, which Xcode fetches with that account. A free team's lasts 7 days:
# run this again when the app stops opening.
#
# Usage: scripts/mac.sh [--build | --share]     --build: only build. TEAM=<team id> if there is more than one.
#
# --share: only build, for a Mac that is not in the profile. Signed with the same certificate but without a profile,
# so it does not run out and opens on any Apple silicon Mac it is copied to with scp or rsync (a download or AirDrop
# is stopped by Gatekeeper: it is not notarised). Without a profile there is no Keychain: the pairing, token and all,
# is in ~/.config/gjetr/pairing, readable by its user only.
set -euo pipefail
cd "${0:A:h}/.."

BUNDLE_ID=${GJETR_BUNDLE_ID:-dev.kaupang.gjetr.dev}
if [[ -z "${TEAM:-}" ]]; then
  TEAMS=($(security find-certificate -a -c "Apple Development" -p 2>/dev/null | python3 -c '
import re, subprocess, sys
teams = set()
for pem in re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", sys.stdin.read(), re.S):
    subj = subprocess.run(["openssl", "x509", "-noout", "-subject"], input=pem, capture_output=True, text=True).stdout
    m = re.search(r"OU\s*=\s*([A-Z0-9]{10})", subj)
    if m: teams.add(m.group(1))
print(" ".join(sorted(teams)))'))
  (( ${#TEAMS} == 1 )) || { print -u2 "Found ${#TEAMS} teams (${TEAMS[*]:-none}): set TEAM=<team id>."; exit 1; }
  TEAM=${TEAMS[1]}
fi
[[ -d Gjetr.xcodeproj && -f App/Web/themes.json ]] || ./scripts/gen.sh

mkdir -p build
if [[ "${1:-}" == --share ]]; then
  print "Building for another Mac, team $TEAM, bundle $BUNDLE_ID"
  xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -configuration Debug \
    -destination 'platform=macOS,variant=Mac Catalyst,arch=arm64' -derivedDataPath build/mac-share \
    CURRENT_PROJECT_VERSION="$(date +%Y%m%d.%H%M%S)" GJETR_BUNDLE_ID="$BUNDLE_ID" CODE_SIGN_IDENTITY=- GJETR_MAC_ENTITLEMENTS= \
    'SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) DEBUG GJETR_TOKEN_FILE' \
    build > build/mac-share.log 2>&1 && RC=0 || RC=$?
  grep -E "error:|BUILD (SUCCEEDED|FAILED)" build/mac-share.log | sort -u || true
  (( RC == 0 )) || { print -u2 "The build failed (above; all of it in ios/build/mac-share.log)."; exit 1; }
  APP=build/mac-share/Build/Products/Debug-maccatalyst/Gjetr.app
  # Inside out, the app last; only the app has entitlements.
  for P in "$APP"/Contents/Frameworks/*(N) "$APP"/Contents/MacOS/*.dylib(N); do
    codesign --force --options runtime --timestamp=none --sign "Apple Development" "$P"
  done
  codesign --force --options runtime --timestamp=none --sign "Apple Development" --entitlements App/MacShare.entitlements "$APP"
  codesign --verify --deep --strict "$APP"
  print "$PWD/$APP"
  exit 0
fi
print "Building for this Mac, team $TEAM, bundle $BUNDLE_ID"
xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -configuration Debug \
  -destination 'platform=macOS,variant=Mac Catalyst,arch=arm64' -derivedDataPath build/mac \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  CURRENT_PROJECT_VERSION="$(date +%Y%m%d.%H%M%S)" GJETR_BUNDLE_ID="$BUNDLE_ID" DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development" \
  build > build/mac-signed.log 2>&1 && RC=0 || RC=$?
grep -E "error:|BUILD (SUCCEEDED|FAILED)" build/mac-signed.log | sort -u || true
(( RC == 0 )) || { print -u2 "The build failed (above; all of it in ios/build/mac-signed.log)."; exit 1; }

APP=build/mac/Build/Products/Debug-maccatalyst/Gjetr.app
[[ "${1:-}" != --build ]] || { print "$PWD/$APP"; exit 0; }

# Only ever in the place of itself.
TO=/Applications/Gjetr.app
if [[ -e "$TO" ]]; then
  HAVE=$(plutil -extract CFBundleIdentifier raw -o - "$TO/Contents/Info.plist" 2>/dev/null || true)
  [[ "$HAVE" == "$BUNDLE_ID" ]] || { print -u2 "$TO is another app (${HAVE:-unknown}): left alone. The build is $PWD/$APP"; exit 1; }
fi
# The running one is asked to quit first; the agents are on the host and go on.
for P in "$PWD/$APP" "$TO"; do pkill -TERM -f "^$P/Contents/MacOS/Gjetr" || true; done
while pgrep -f "^($PWD/$APP|$TO)/Contents/MacOS/Gjetr" >/dev/null; do sleep 0.1; done
rm -rf "$TO"
ditto "$APP" "$TO"
# With a version of its own for each build, so the Dock and Finder take a new icon instead of the one they keep.
touch "$TO"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$TO"
print "$TO"
open "$TO"
