#!/usr/bin/env bash
# Builds and starts Gjetr for Linux; everything after goes to it (--help lists it).
# GJETR_FEATURES=ghostty-rs builds both terminal engines (--engine ghostty-rs).
set -euo pipefail
cd "$(dirname "$0")"
work="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}"
export PKG_CONFIG_PATH="$work/gtkghostty/lib/pkgconfig" CARGO_TARGET_DIR="$work/target"
export GJETR_FIXTURES="$PWD/../../fixtures/terminal"
[ -f dist/theme.js ] || node pages/build.mjs
cargo build --release -q -p gjetr-linux ${GJETR_FEATURES:+--features "$GJETR_FEATURES"}
exec "$CARGO_TARGET_DIR/release/${GJETR_BIN:-gjetr-app}" "$@"
