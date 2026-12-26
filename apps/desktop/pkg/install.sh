#!/usr/bin/env bash
# Builds the Linux app and puts it in place.
#   pkg/install.sh                 for this user: ~/.local/bin/gjetr-app, with its pages, icon and launcher entry
#   DESTDIR=… PREFIX=/usr pkg/install.sh     into a package (PKGBUILD)
#   pkg/install.sh --build         builds and leaves it at that
#   pkg/install.sh --remove        takes the user's install away again; settings stay
# To build it needs Rust, Node, git, meson, cmake and clang; to run, gtk4, webkitgtk-6.0, libsecret and libghostty-vt,
# and gst-plugins-good for dictation, reading aloud and the waiting music.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd -P)"
prefix="${DESTDIR:-}${PREFIX:-$HOME/.local}"
into_package=${DESTDIR:+yes}
unset DESTDIR # or the C libraries that cargo builds would install themselves into the package too
share="$prefix/share"
files=("$prefix/bin/gjetr-app" "$share/applications/no.nyta.gjetr.desktop" "$share/icons/hicolor/512x512/apps/no.nyta.gjetr.png")
known() { [ -n "$into_package" ] || { update-desktop-database -q "$share/applications" || true; gtk4-update-icon-cache -qtf "$share/icons/hicolor" 2>/dev/null || true; }; }
if [ "${1:-}" = --remove ]; then
  rm -f "${files[@]}"; rm -rf "$share/gjetr/pages"; known; exit
fi

cd "$here"
[ -d ../../node_modules ] || (cd ../.. && npm ci)
node pages/build.mjs
target="$(realpath -m "${CARGO_TARGET_DIR:-target}")"
# Both terminal engines, and the choice between them in the settings.
./setup.sh "$target/engines"
PKG_CONFIG_PATH="$target/engines/gtkghostty/lib/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}" \
  cargo build --release -p gjetr-linux --bin gjetr-app --features ghostty-rs
bin="$target/release/gjetr-app"
[ "${1:-}" != --build ] || exit 0

# Whole or not at all: an app that runs keeps the files it started with.
install -d "$prefix/bin" "$share/applications" "$share/icons/hicolor/512x512/apps" "$share/gjetr"
install -m755 -s "$bin" "$prefix/bin/.gjetr-app.new" && mv -f "$prefix/bin/.gjetr-app.new" "${files[0]}"
install -m644 pkg/no.nyta.gjetr.desktop "${files[1]}"
install -m644 pkg/no.nyta.gjetr.png "${files[2]}"
rm -rf "$share/gjetr/pages.new"; cp -r dist "$share/gjetr/pages.new"
rm -rf "$share/gjetr/pages"; mv "$share/gjetr/pages.new" "$share/gjetr/pages"
known
echo "installed: ${files[0]}"
