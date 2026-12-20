#!/bin/sh
# The host as one standalone Bun executable (ADR-0019). Bun's own runtime and the host's code and files are inside;
# it needs no Bun, Node or repo where it runs.
#
#   scripts/build-bun-exe.sh [--bytecode] [--target T]... [--version V] [--out DIR]
#
# Without --version: build/gjetr-bun for this machine (with --bytecode also build/gjetr-bun-bytecode, to
# compare). With --version V: release files in DIR (default build/release), one per --target (default: both
# release targets), named gjetr-host-V-<target>, built with bytecode and V as the host's version, and their
# sums in DIR/SHA256SUMS.host. Targets: linux-x64, darwin-arm64 (any Bun target name without the bun- prefix).
# The Bun that builds is the Bun inside, so it must be the pinned one: BUN_VERSION below; GJETR_ANY_BUN=1 skips the check.
# --trim (Bun 1.5) leaves out Bun's own CLI, which the host never runs: 168 → 96 MB on linux-x64, the same start,
# memory and throughput (findings/host-runtime-bun-1-5.md).
set -eu
cd "$(dirname "$0")/.."
BUN_VERSION=1.5.0
bytecode=; version=; out=; targets=
while [ $# -gt 0 ]; do
	case $1 in
	--bytecode) bytecode=1 ;;
	--target) targets="$targets $2"; shift ;;
	--version) version=$2; shift ;;
	--out) out=$2; shift ;;
	*) echo "build-bun-exe.sh: unknown argument $1" >&2; exit 2 ;;
	esac
	shift
done
have=$(bun --version)
if [ "$have" != "$BUN_VERSION" ] && [ -z "${GJETR_ANY_BUN:-}" ]; then
	echo "build-bun-exe.sh: Bun $have here, $BUN_VERSION pinned (set GJETR_ANY_BUN=1 to build anyway)" >&2
	exit 1
fi
node packages/plugin/build.mjs
node scripts/pack-assets.mjs build/assets.pack

if [ -z "$version" ]; then
	[ -z "$targets" ] || { echo "build-bun-exe.sh: --target goes with --version" >&2; exit 2; }
	bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig apps/host/bin/bun-main.ts --outfile build/gjetr-bun
	[ -z "$bytecode" ] || bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --bytecode --format=esm --trim apps/host/bin/bun-main.ts --outfile build/gjetr-bun-bytecode
	ls -l build/gjetr-bun*
	exit 0
fi

case $version in *[!0-9A-Za-z.+-]* | '') echo "build-bun-exe.sh: version '$version' is not a version" >&2; exit 2 ;; esac
out=${out:-build/release}
mkdir -p "$out"
: > "$out/SHA256SUMS.host"
for t in ${targets:-linux-x64 darwin-arm64}; do
	f="gjetr-host-$version-$t"
	bun build --compile --no-compile-autoload-dotenv --no-compile-autoload-bunfig --target="bun-$t" --bytecode --format=esm --trim --define "GJETR_HOST_VERSION=\"$version\"" \
		apps/host/bin/bun-main.ts --outfile "$out/$f"
	(cd "$out" && sha256sum "$f" >> SHA256SUMS.host)
done
cat "$out/SHA256SUMS.host"
ls -l "$out"
