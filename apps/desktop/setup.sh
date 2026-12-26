#!/usr/bin/env bash
# Builds gtkghostty, one of the two terminal engines, at a pinned commit and as a library that goes into the app.
# Needs (Arch): libghostty-vt meson git. pkg/install.sh runs it too.
#   ./setup.sh [folder]      there instead of ~/scratch/linux-client
set -euo pipefail
work="${1:-${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}}"
pin=2176045f7c
src="$work/src-gtkghostty" lib="$work/gtkghostty"
mkdir -p "$work"
[ -d "$src/.git" ] || git clone -q https://github.com/mfat/gtkghostty "$src"
if [ "$(cat "$lib/pin" 2>/dev/null)" != "$pin" ]; then
  git -C "$src" checkout -q "$pin"
  rm -rf "$src/_build" "$lib"
  meson setup "$src/_build" "$src" --prefix="$lib" --libdir=lib --buildtype=release -Dintrospection=false >/dev/null
  meson install -C "$src/_build" >/dev/null
  # Its build knows only a shared library. The same objects as an archive go into the app, and leave nothing to ship.
  rm "$lib"/lib/*.so*
  ar rcs "$lib/lib/libgtkghostty-1.a" "$src"/_build/src/libgtkghostty-1.so*.p/*.o
  sed -i 's/^Requires: gtk4$/Requires: gtk4, libghostty-vt/' "$lib/lib/pkgconfig/gtkghostty.pc"
  echo "$pin" >"$lib/pin"
fi
echo "gtkghostty at $pin: $lib"
[ $# -eq 0 ] || exit 0
# What cargo needs to build and test without run.sh.
printf 'export CARGO_TARGET_DIR=%q PKG_CONFIG_PATH=%q\n' "$work/target" "$lib/lib/pkgconfig" >"$work/env.sh"
