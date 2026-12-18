#!/bin/zsh
# Builds Gjetr for a real iPad (or iPhone) signed with a free Apple ID (Personal Team) and installs it.
#
# Once, by hand (see README.md, "On the iPad"):
#   1. Xcode → Settings → Accounts → + → Apple ID (a Personal Team appears).
#   2. Pair the iPad by cable, unlock it, tap "Trust This Computer".
#   3. iPad: Settings → Privacy & Security → Developer Mode → on (restarts).
#   4. After the first install: Settings → General → VPN & Device Management → your Apple ID → Trust.
#
# Usage: scripts/install-ipad.sh [device-udid]   (TEAM=<team id> if more than one team is signed in)
# The bundle ID is dev.kaupang.gjetr.dev (GJETR_BUNDLE_ID), so the clean dev.kaupang.gjetr stays unregistered.
# Free provisioning profiles last 7 days: run this again when the app stops opening.
set -euo pipefail
cd "${0:A:h}/.."

BUNDLE_ID=${GJETR_BUNDLE_ID:-dev.kaupang.gjetr.dev}

# The team: given, or the one Apple Development certificate in the keychain (OU of its subject).
if [[ -z "${TEAM:-}" ]]; then
  TEAMS=($(security find-certificate -a -c "Apple Development" -p 2>/dev/null | python3 -c '
import re, subprocess, sys
pems = re.findall(r"-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----", sys.stdin.read(), re.S)
teams = set()
for pem in pems:
    subj = subprocess.run(["openssl", "x509", "-noout", "-subject"], input=pem, capture_output=True, text=True).stdout
    m = re.search(r"OU\s*=\s*([A-Z0-9]{10})", subj)
    if m: teams.add(m.group(1))
print(" ".join(sorted(teams)))'))
  if (( ${#TEAMS} == 0 )); then
    print -u2 "No Apple Development certificate yet. Add the Apple ID in Xcode → Settings → Accounts, select its"
    print -u2 "Personal Team and press 'Manage Certificates… → + → Apple Development', or set TEAM=<team id>."
    exit 1
  fi
  if (( ${#TEAMS} > 1 )); then print -u2 "More than one team (${TEAMS[*]}): set TEAM=<team id>."; exit 1; fi
  TEAM=${TEAMS[1]}
fi

# The device: given, or the one connected and paired.
DEVICE=${1:-}
if [[ -z "$DEVICE" ]]; then
  JSON=$(mktemp)
  xcrun devicectl list devices --json-output "$JSON" >/dev/null
  DEVICE=$(python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))["result"]["devices"]
ok = [x for x in d if x.get("connectionProperties", {}).get("pairingState") == "paired"
      and x.get("hardwareProperties", {}).get("platform") == "iOS"]
print(ok[0]["hardwareProperties"]["udid"] if len(ok) == 1 else "")' "$JSON")
  rm -f "$JSON"
  if [[ -z "$DEVICE" ]]; then
    print -u2 "No single paired iPad/iPhone found. 'xcrun devicectl list devices' shows them; pass the UDID."
    exit 1
  fi
fi

[[ -d Gjetr.xcodeproj && -d App/Web ]] || ./scripts/gen.sh

print "Building for $DEVICE, team $TEAM, bundle $BUNDLE_ID"
xcodebuild -project Gjetr.xcodeproj -scheme Gjetr -configuration Debug \
  -destination "id=$DEVICE" -derivedDataPath build/device \
  -allowProvisioningUpdates \
  GJETR_BUNDLE_ID="$BUNDLE_ID" DEVELOPMENT_TEAM="$TEAM" CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="Apple Development" \
  build | grep -E "error:|warning: .*provision|BUILD (SUCCEEDED|FAILED)" || true

APP=build/device/Build/Products/Debug-iphoneos/Gjetr.app
[[ -d "$APP" ]] || { print -u2 "The build failed (see above)."; exit 1; }

xcrun devicectl device install app --device "$DEVICE" "$APP"
xcrun devicectl device process launch --device "$DEVICE" "$BUNDLE_ID" || \
  print "Installed. If it does not open: Settings → General → VPN & Device Management → trust the developer."
