#!/bin/zsh
# Plays a script of steps in the Mac app (App/Sources/Mac/MacDriver.swift) against a real host, unattended:
#   scripts/mac-drive.sh <folder with steps.json>
# The app is built without a certificate, so it has no Keychain of its own: the endpoint is read from the login
# keychain (item `gjetr-mac-trial`) and passed in the environment. Its settings are in <folder>/config, and the
# pictures and log.txt come beside steps.json. ONLY=t1,t2 are the agents it may write to besides those it starts:
# with any other in the middle it stops. Kills only the app it started.
set -euo pipefail
cd "${0:A:h}/.."
DIR=${1:A}
WAIT=${WAIT:-120}
rm -f "$DIR/log.txt"
GJETR_ENDPOINT=$(security find-generic-password -s gjetr-mac-trial -w) GJETR_CONFIG_DIR="$DIR/config" \
  build/dd/Build/Products/Debug-maccatalyst/Gjetr.app/Contents/MacOS/Gjetr \
  -GjetrScript "$DIR/steps.json" -GjetrOnly "${ONLY:-}" -GjetrNoNotificationPrompt YES "${@:2}" >"$DIR/app.log" 2>&1 &
APP=$!
trap 'kill $APP 2>/dev/null || true' EXIT
for _ in $(seq $((WAIT * 2))); do
  grep -qx done "$DIR/log.txt" 2>/dev/null && break
  kill -0 $APP 2>/dev/null || { print "the app quit"; break; }
  sleep 0.5
done
cat "$DIR/log.txt" 2>/dev/null || print "no log"
