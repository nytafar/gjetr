#!/bin/sh
# Builds the pages (apps/ui) into App/Web and generates Gjetr.xcodeproj. Run before xcodebuild.
# The bundle is built here, not in an Xcode script phase: node is not on Xcode's PATH, and the script
# sandbox stops writes outside declared outputs (research/ios-shell-platform.md §7).
set -eu
cd "$(dirname "$0")/.."
ROOT=$(cd .. && pwd)
if [ ! -f "$ROOT/vendor/obsidian-herdr/manifest.json" ]; then
  git -C "$ROOT" submodule update --init
fi
if [ ! -d "$ROOT/node_modules" ]; then
  (cd "$ROOT" && npm ci)
fi
rm -rf App/Web
node "$ROOT/apps/ui/build.mjs" --app --out "$PWD/App/Web"
node "$ROOT/ios/scripts/gen-themes.mjs" "$PWD/App/Web/themes.json"
xcodegen generate --quiet
echo "generated ios/Gjetr.xcodeproj with the pages in ios/App/Web"
