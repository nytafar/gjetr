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
BIN=build/dd/Build/Products/Debug-maccatalyst/Gjetr.app/Contents/MacOS/Gjetr
ENV=(GJETR_CONFIG_DIR="$DIR/config")
FLAGS=(-GjetrNoNotificationPrompt YES)
# SIGNED=1: the app scripts/mac.sh built, with its own Keychain, its real settings and notifications; PAIR=1 pairs it first.
if [[ -n "${SIGNED:-}" ]]; then
  BIN=build/mac/Build/Products/Debug-maccatalyst/Gjetr.app/Contents/MacOS/Gjetr
  ENV=(); FLAGS=()
  [[ -z "${PAIR:-}" ]] || ENV=(GJETR_PAIR="$(security find-generic-password -s gjetr-mac-trial -w)")
else
  ENV+=(GJETR_ENDPOINT="$(security find-generic-password -s gjetr-mac-trial -w)")
fi
[[ ${#ENV} == 0 ]] || export "${ENV[@]}"
"$BIN" -GjetrScript "$DIR/steps.json" -GjetrOnly "${ONLY:-}" "${FLAGS[@]}" "${@:2}" >"$DIR/app.log" 2>&1 &
APP=$!
trap 'kill $APP 2>/dev/null || true' EXIT
for _ in $(seq $((WAIT * 2))); do
  grep -qx done "$DIR/log.txt" 2>/dev/null && break
  kill -0 $APP 2>/dev/null || { print "the app quit"; break; }
  sleep 0.5
done
cat "$DIR/log.txt" 2>/dev/null || print "no log"
