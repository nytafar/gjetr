#!/usr/bin/env bash
# The same program output in Ghostty and in the probe, measured from outside: CPU and memory of the
# terminal's own process, and the frames it hands to the compositor (wl_surface commits with a buffer).
#   ./versus.sh ink|dense|light [seconds]
set -euo pipefail
cd "$(dirname "$0")"
work=$1 secs=${2:-6}
./run.sh --emit light 0
bin="$HOME/scratch/linux-client/target/release/gjetr-linux-probe"
tmp=$(mktemp -d)
printf '#!/bin/bash\nsleep 2\ntouch %s/$1.go\n%s --emit %s %s\ntouch %s/$1.done\nsleep 1\n' "$tmp" "$bin" "$work" "$secs" "$tmp" >"$tmp/prog"
chmod +x "$tmp/prog"
cat >"$tmp/ghostty.conf" <<C
config-file = ?"$HOME/.local/state/omarchy/current/theme/ghostty.conf"
font-family = "JetBrainsMono Nerd Font"
font-size = 9
window-padding-x = 14
window-padding-y = 14
window-width = 120
window-height = 40
window-decoration = none
cursor-style-blink = false
confirm-close-surface = false
gtk-single-instance = false
C
run() { # name command
  printf '#!/bin/bash\nWAYLAND_DEBUG=%s exec %s >%s/%s.log 2>&1\n' "${TRACE:-}" "$2" "$tmp" "$1" >"$tmp/$1.sh"
  [ -n "${TRACE:-}" ] || sed -i 's/WAYLAND_DEBUG= //' "$tmp/$1.sh"
  hyprctl dispatch "hl.dsp.exec_cmd('bash $tmp/$1.sh', {workspace='${WS:-4} silent', float=true, no_initial_focus=true})" >/dev/null
  for _ in {1..100}; do [ -e "$tmp/$1.go" ] && break; sleep 0.05; done
  local shell pid c0 c1 t0 t1 pss
  shell=$(pgrep -f "$tmp/prog $1" | head -1)
  pid=$(pgrep -f -- "$3" | head -1)
  c0=$(awk '{print $14+$15}' "/proc/$pid/stat"); t0=$(date +%s%N)
  while [ ! -e "$tmp/$1.done" ]; do sleep 0.1; done
  c1=$(awk '{print $14+$15}' "/proc/$pid/stat"); t1=$(date +%s%N)
  pss=$(awk '/^Pss:/{print int($2/1024)}' "/proc/$pid/smaps_rollup")
  local frames=null
  [ -n "${TRACE:-}" ] && frames=$(grep -cE 'wl_surface#[0-9]+\.attach\(wl_buffer' "$tmp/$1.log" || true)
  jq -nc --arg n "$1" --arg w "$work" --argjson cpu $(((c1 - c0) * 10)) --argjson ms $(((t1 - t0) / 1000000)) --argjson pss "$pss" --argjson f "$frames" \
    '{terminal:$n,work:$w,ms:$ms,cpuPct:($cpu/$ms*100|round),pssMb:$pss,buffers:$f}'
  sleep 1.5; kill "$pid" 2>/dev/null || true; sleep 0.5
}
run ghostty "ghostty --config-default-files=false --config-file=$tmp/ghostty.conf -e $tmp/prog ghostty" "ghostty --config-default-files=false --config-file=$tmp"
run probe "$bin --no-pages --grid 120x40 --title versus -- $tmp/prog probe" "gjetr-linux-probe --no-pages --grid 120x40 --title versus"
rm -rf "$tmp"
