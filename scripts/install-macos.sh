#!/bin/sh
# Installs gjetr for this user on macOS. Idempotent.
#
#   scripts/install-macos.sh                     the host from this checkout, run by Bun when there is one, else by
#                                                Node 24+
#   scripts/install-macos.sh --node              the same, run by Node even when there is a Bun
#   scripts/install-macos.sh --exe <file>        the host as one executable (gjetr-host-<version>-darwin-arm64)
#   scripts/install-macos.sh --release <version> that executable from the GitHub release (0.3.2 or v0.3.2),
#                                                checked against the release's SHA256SUMS
#
#   1. ~/.local/bin/gjetr: a link to the checkout's CLI (its first line picks Bun or Node each time it runs;
#      GJETR_RUNTIME=node picks Node), or the executable itself (a link to the local-mode client from an
#      earlier install goes: the desktop clients went with protocol v1)
#   2. a LaunchAgent for the host, written but not loaded:
#        launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/no.nyta.gjetr.plist
#
# The executable is signed ad hoc (by Bun), not with a Developer ID, and not notarized: macOS kills it if it carries
# the quarantine mark a browser or AirDrop puts on a download. curl does not set that mark, and --exe takes it off.
set -eu
REPO_SLUG=nytafar/gjetr
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mode=source; exe=; runtime=
case "${1:-}" in
'') ;;
--node) runtime=node ;;
--exe) mode=exe; exe=${2:?--exe needs a file} ;;
--release) mode=release; version=${2:?--release needs a version}; version=${version#v} ;;
*) echo "install-macos.sh [--node | --exe <file> | --release <version>]" >&2; exit 2 ;;
esac
mkdir -p "$bin"

if [ "$mode" = release ]; then
	[ "$(uname -m)" = arm64 ] || { echo "no release executable for $(uname -m) (darwin-arm64 only)" >&2; exit 1; }
	name="gjetr-host-$version-darwin-arm64"
	tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
	url=${GJETR_RELEASE_URL:-https://github.com/$REPO_SLUG/releases/download/v$version}
	curl -fsSL -o "$tmp/$name" "$url/$name"
	curl -fsSL -o "$tmp/SHA256SUMS" "$url/SHA256SUMS"
	(cd "$tmp" && grep " $name\$" SHA256SUMS | shasum -a 256 -c -) || { echo "$name does not match the release's SHA256SUMS" >&2; exit 1; }
	exe="$tmp/$name"
fi

if [ "$mode" = source ]; then
	# The agent's runtime by its own path: a version manager's shim needs its shell, which launchd has not.
	# The runtime says where it is itself, through whatever version manager put it on PATH (mise, asdf, volta).
	where() { command -v "$1" >/dev/null 2>&1 && "$1" -e 'console.log(process.execPath)' 2>/dev/null || true; }
	run=; [ "$runtime" = node ] || run=$(where bun)
	if [ -n "$run" ]; then runtime=bun; else runtime=node; run=$(where node); fi
	# Bun as gjetr.mjs starts it: no .env or bunfig.toml from the working folder.
	flags=; [ "$runtime" = bun ] && flags=" --no-env-file --config=/dev/null"
	[ -x "$run" ] || { echo "neither bun nor node found: install one (Bun 1.4.5, or Node 24 or newer)" >&2; exit 1; }
	rm -f "$bin/gjetr" # mv over a link would follow it on macOS
	ln -s "$repo/apps/host/bin/gjetr.mjs" "$bin/gjetr"
else
	[ -f "$exe" ] || { echo "no such file: $exe" >&2; exit 1; }
	rm -f "$bin/.gjetr.new" # a link left by an interrupted install: cp would write through it
	cp "$exe" "$bin/.gjetr.new"
	xattr -d com.apple.quarantine "$bin/.gjetr.new" 2>/dev/null || true
	chmod +x "$bin/.gjetr.new"
	mv -f "$bin/.gjetr.new" "$bin/gjetr"
fi
if [ "$mode" = source ]; then echo "link: $bin/gjetr -> $repo/apps/host/bin/gjetr.mjs (the host runs on $runtime: $run)"; else echo "executable: $bin/gjetr ($("$bin/gjetr" --version))"; fi
ln -sfn gjetr "$bin/gjetr-live" # the name before the rename stays callable
case "$(readlink "$bin/gjetr-live-local" 2>/dev/null)" in "$repo"/*) rm -f "$bin/gjetr-live-local" ;; esac

# The host starts codex, hc and claude by name: the agent's PATH has the folders they are in now.
path="$bin"
for c in codex hc claude; do
	d=$(dirname "$(command -v "$c" 2>/dev/null || echo /usr/bin/x)")
	case ":$path:" in *":$d:"*) ;; *) path="$path:$d" ;; esac
done
if [ "$mode" = source ]; then
	args="<string>$run</string>$( [ -n "$flags" ] && echo "<string>--no-env-file</string><string>--config=/dev/null</string>" )<string>$repo/apps/host/bin/gjetr.mjs</string><string>serve</string>"
	path="$path:$(dirname "$run")"
	# Node too, when there is one: what the host starts may be a node script (codex from npm).
	node=$(command -v node 2>/dev/null || true)
	[ -n "$node" ] && case ":$path:" in *":$(dirname "$node"):"*) ;; *) path="$path:$(dirname "$node")" ;; esac
else
	args="<string>$bin/gjetr</string><string>serve</string>"
fi
for d in /opt/homebrew/bin /usr/local/bin /usr/bin /bin; do case ":$path:" in *":$d:"*) ;; *) path="$path:$d" ;; esac; done

logs="$HOME/Library/Logs/gjetr"
mkdir -p "$logs" "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/no.nyta.gjetr.plist"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>no.nyta.gjetr</string>
  <key>ProgramArguments</key>
  <array>$args</array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$path</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$logs/host.log</string>
  <key>StandardErrorPath</key><string>$logs/host.log</string>
</dict>
</plist>
PLIST
echo "LaunchAgent: $plist (not loaded)"
old="$HOME/Library/LaunchAgents/no.nyta.gjetr-live.plist"
if [ -e "$old" ]; then
	echo "the LaunchAgent from before the rename is still there: launchctl bootout gui/$(id -u) $old && rm $old,"
	echo "  then load the new one. Its first start moves ~/Library/Application Support/gjetr-live over."
fi
