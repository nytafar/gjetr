#!/usr/bin/env bash
# Starts the probe: your shell in the terminal, or the program after `--`.
set -euo pipefail
cd "$(dirname "$0")"
work="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}"
export PKG_CONFIG_PATH="$work/prefix/lib/pkgconfig" CARGO_TARGET_DIR="$work/target"
export GJETR_FIXTURES="$PWD/../../fixtures/terminal"
export GJETR_UI_DIST="${GJETR_UI_DIST:-$PWD/../../apps/ui/dist}"
[ -d "$GJETR_UI_DIST" ] || export GJETR_UI_DIST="$HOME/code/gjetr-live/apps/ui/dist"
cargo build --release -q
exec "$CARGO_TARGET_DIR/release/gjetr-linux-probe" "$@"
