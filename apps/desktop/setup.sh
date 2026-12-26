#!/usr/bin/env bash
# Builds gtkghostty at a pinned commit into a prefix of its own. Needs (Arch): libghostty-vt
# webkitgtk-6.0 meson gobject-introspection, and Rust.
set -euo pipefail
work="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}"
pin=2176045f7c
src="$work/src-gtkghostty"
mkdir -p "$work"
[ -d "$src/.git" ] || git clone -q https://github.com/mfat/gtkghostty "$src"
echo "gtkghostty at $(git -C "$src" rev-parse --short=10 HEAD) (written against $pin)"
[ -d "$src/_build" ] || meson setup "$src/_build" "$src" --prefix="$work/prefix" --libdir=lib --buildtype=release
meson install -C "$src/_build"
# What cargo needs to build and test without run.sh.
printf 'export CARGO_TARGET_DIR=%q PKG_CONFIG_PATH=%q LD_LIBRARY_PATH=%q\n' "$work/target" "$work/prefix/lib/pkgconfig" "$work/prefix/lib" >"$work/env.sh"
