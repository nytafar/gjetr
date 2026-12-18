#!/bin/sh
# The host as one standalone Bun executable: build/gjetr-live-bun (and, with --bytecode, also
# build/gjetr-live-bun-bytecode). Bun's own runtime and the host's code and files are inside; it needs
# no Bun, Node or repo where it runs.
#
#   scripts/build-bun-exe.sh [--bytecode]
set -eu
cd "$(dirname "$0")/.."
node packages/plugin/build.mjs
node scripts/pack-assets.mjs build/assets.pack
bun build --compile apps/host/bin/bun-main.ts --outfile build/gjetr-live-bun
if [ "${1:-}" = "--bytecode" ]; then
	bun build --compile --bytecode --format=esm apps/host/bin/bun-main.ts --outfile build/gjetr-live-bun-bytecode
fi
ls -l build/gjetr-live-bun*
