#!/usr/bin/env bash
# What the whole app costs, web processes included, while nobody touches it: CPU and memory of its process
# tree on the hidden screen.
#   ./rest.sh <seconds> [options to the app…]
set -euo pipefail
cd "$(dirname "$0")"
secs=$1; shift
tree() { local p; echo "$1"; for p in $(pgrep -P "$1" || true); do tree "$p"; done; }
ticks() { local p n=0; for p in $(tree "$1"); do n=$((n + $(awk '{print $14+$15}' "/proc/$p/stat" 2>/dev/null || echo 0))); done; echo "$n"; }
pid=$(./nested.sh run ./run.sh "$@")
sleep 12
a=$(ticks "$pid"); sleep "$secs"; b=$(ticks "$pid")
awk -v n=$((b - a)) -v s="$secs" -v o="$*" 'BEGIN { printf "%s | cpu %.1f %%\n", o, n / s }'
for p in $(tree "$pid"); do
  echo "  $(awk '/^Pss:/{print int($2/1024)}' "/proc/$p/smaps_rollup" 2>/dev/null || echo '?') MB  $(cat "/proc/$p/comm" 2>/dev/null)"
done
kill "$pid"; sleep 1
