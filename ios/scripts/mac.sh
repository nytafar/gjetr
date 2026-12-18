#!/bin/zsh
# Builds Gjetr for this Mac (Mac Catalyst), signed with your Apple ID's team, and starts it.
#
# Once, by hand: Xcode → Settings → Accounts → + → Apple ID, as for the iPad (README.md, "On the iPad", step 1).
# The Keychain needs a provisioning profile, which Xcode fetches with that account. A free team's lasts 7 days:
# run this again when the app stops opening.
#
# Usage: scripts/mac.sh [--build]     --build: do not start it. TEAM=<team id> if there is more than one.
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
print "Building for this Mac, team $TEAM, bundle $BUNDLE_ID"
xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -configuration Debug \
  -destination 'platform=macOS,variant=Mac Catalyst,arch=arm64' -derivedDataPath build/mac \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  GJETR_BUNDLE_ID="$BUNDLE_ID" DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development" \
  build > build/mac-signed.log 2>&1 && RC=0 || RC=$?
grep -E "error:|BUILD (SUCCEEDED|FAILED)" build/mac-signed.log | sort -u || true
(( RC == 0 )) || { print -u2 "The build failed (above; all of it in ios/build/mac-signed.log)."; exit 1; }

APP=build/mac/Build/Products/Debug-maccatalyst/Gjetr.app
print "$PWD/$APP"
[[ "${1:-}" == --build ]] || open "$APP"
