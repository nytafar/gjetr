#!/usr/bin/env bash
# Screenshots of the mock at the e-reader's size (1872x1404 px at density 1.5), into shots/.
#   ./shots.sh            every direction, orientation and theme, plus the one-tap-away pages
# Needs chromium. Each run is wrapped in a timeout: headless chromium can hang after it has written the file.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here/shots"
shot() { # name, query, orientation
	local size="1248,936"; [ "$3" = port ] && size="936,1248"
	local profile out="$here/shots/$1.png"; profile="$(mktemp -d)"
	rm -f "$out"
	# Chromium writes the file and then may not exit: wait for the file, then stop it (40 s at most).
	timeout 40 chromium --headless --disable-gpu --hide-scrollbars --user-data-dir="$profile" \
		--window-size="$size" --force-device-scale-factor=1.5 --virtual-time-budget=3000 \
		--screenshot="$out" "file://$here/index.html?shot=1&o=$3&$2" >/dev/null 2>&1 &
	local pid=$! n=0
	while [ ! -s "$out" ] && [ $n -lt 80 ] && kill -0 $pid 2>/dev/null; do sleep 0.5; n=$((n + 1)); done
	sleep 0.5; kill $pid 2>/dev/null; wait $pid 2>/dev/null
	[ -s "$out" ] || echo "failed: $1"
	rm -rf "$profile"
}
for d in still margin evening book; do
	for o in land port; do
		for t in bare line; do shot "$d-$o-$t" "d=$d&t=$t" "$o"; done
	done
done
shot still-port-bare-workspace "d=still&t=bare&s=index" port
shot margin-land-bare-workspace "d=margin&t=bare&s=index" land
shot margin-port-bare-agents "d=margin&t=bare&s=agents" port
shot margin-port-line-workspace "d=margin&t=line&s=index" port
shot evening-port-bare-index "d=evening&t=bare&s=index" port
shot evening-port-line-index "d=evening&t=line&s=index" port
shot book-port-bare-index "d=book&t=bare&s=index" port
shot book-land-bare-call "d=book&t=bare&s=call" land
shot book-port-bare-call "d=book&t=bare&s=call" port
ls "$here/shots"
