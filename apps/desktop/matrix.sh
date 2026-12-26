#!/usr/bin/env bash
# Every workload twice, the terminal alone and beside the three pages. Appends to $OUT.
set -euo pipefail
cd "$(dirname "$0")"
OUT="${OUT:-$HOME/scratch/linux-client/results.jsonl}"
export WS="${WS:-4}"
for rep in 1 2; do
  for work in ${WORKS:-idle flood paced ink dense echo}; do
    ./on-screen.sh 40 ./run.sh --bench "$work" --secs "${SECS:-5}" --grid 120x40 --no-pages | grep '^{' >>"$OUT" || echo "failed: $work alone"
    ./on-screen.sh 40 ./run.sh --bench "$work" --secs "${SECS:-5}" --grid 120x40 --float | grep '^{' >>"$OUT" || echo "failed: $work with pages"
  done
done
