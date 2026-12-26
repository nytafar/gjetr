#!/usr/bin/env bash
# The same program output in Ghostty and in each of our engines, on the hidden screen (./nested.sh start
# 2800x1800 2), measured from outside: CPU and memory of the terminal's own process, and the frames it hands
# to the compositor.
#   ./versus.sh ink|dense|light [seconds] [engine…]
set -euo pipefail
cd "$(dirname "$0")"
work=$1 secs=${2:-6}; shift; shift || true
engines=("$@"); [ ${#engines[@]} -gt 0 ] || engines=(ghostty gtkghostty)
root="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}"
GJETR_BIN=gjetr-probe ./run.sh --emit light 0
bin="$root/target/release/gjetr-probe" lib="$root/prefix/lib"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/prog" <<P
#!/bin/bash
export LD_LIBRARY_PATH=$lib
sleep 2; touch $tmp/go; $bin --emit $work $secs; touch $tmp/done; sleep 1
P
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
app() { printf '#!/bin/bash\nexport %s\nexec %s >%s/log 2>&1\n' "$1" "$2" "$tmp" >"$tmp/app"; chmod +x "$tmp/app"; }
for e in "${engines[@]}"; do
  rm -f "$tmp"/{go,done,log}
  trace=${TRACE:+WAYLAND_DEBUG=1}
  if [ "$e" = ghostty ]; then
    app "GJETR=1 $trace" "ghostty --config-default-files=false --config-file=$tmp/ghostty.conf -e $tmp/prog"
  else
    app "LD_LIBRARY_PATH=$lib $trace" "$bin --engine $e --no-pages --grid 120x40 -- $tmp/prog"
  fi
  pid=$(./nested.sh run "$tmp/app")
  for _ in {1..100}; do [ -e "$tmp/go" ] && break; sleep 0.05; done
  c0=$(awk '{print $14+$15}' "/proc/$pid/stat"); t0=$(date +%s%N)
  while [ ! -e "$tmp/done" ]; do sleep 0.1; done
  c1=$(awk '{print $14+$15}' "/proc/$pid/stat"); t1=$(date +%s%N)
  pss=$(awk '/^Pss:/{print int($2/1024)}' "/proc/$pid/smaps_rollup")
  frames=null; [ -z "${TRACE:-}" ] || frames=$(grep -cE 'wl_surface#[0-9]+\.attach\(wl_buffer' "$tmp/log" || true)
  jq -nc --arg n "$e" --arg w "$work" --argjson cpu $(((c1 - c0) * 10)) --argjson ms $(((t1 - t0) / 1000000)) --argjson pss "$pss" --argjson f "$frames" \
    '{terminal:$n,work:$w,ms:$ms,cpuPct:($cpu/$ms*100|round),pssMb:$pss,buffers:$f}'
  sleep 1.5; kill "$pid" 2>/dev/null || true; sleep 0.5
done
