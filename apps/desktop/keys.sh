#!/usr/bin/env bash
# Do all keys arrive, once each and in order? Types a text into a program in the terminal on the hidden
# screen and compares what the program read.
#   ./keys.sh <ghostty|engine…>
set -euo pipefail
cd "$(dirname "$0")"
root="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}"
bin="${GJETR_BIN:-$root/target/release/gjetr-linux}"
export GTK_IM_MODULE=gtk-im-context-simple
text='The quick brown fox jumps over ghostty-rs 0123456789 æøå ÆØÅ @{[]}\|~ hhoo tt ss; blåbærsyltetøy på brødskiva, takk!'
for e in "$@"; do
  got=$(mktemp)
  prog=(env -u LD_LIBRARY_PATH bash --norc -c "stty -echo; for i in 1 2 3; do IFS= read -r l; printf '%s\n' \"\$l\" >>$got; done")
  if [ "$e" = ghostty ]; then
    pid=$(./nested.sh run ghostty --config-default-files=false --gtk-single-instance=false -e "${prog[@]}")
  else
    pid=$(LD_LIBRARY_PATH="$root/prefix/lib" ./nested.sh run "$bin" --engine "$e" --no-pages -- "${prog[@]}")
  fi
  sleep 2
  for _ in 1 2 3; do ./nested.sh type "$text"; ./nested.sh key -k Return; done
  sleep 0.5; kill "$pid" 2>/dev/null || true
  ok=$(grep -cxF -- "$text" "$got" || true)
  echo "$e: $ok of 3 lines whole"
  if [ "$ok" != 3 ]; then grep -vxF -- "$text" "$got" | head -3 || echo "  nothing else came"; fi
  rm -f "$got"; sleep 0.5
done
