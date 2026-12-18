#!/bin/sh
# Installs gjetr-live for this user on Linux. Idempotent.
#
#   scripts/install-linux.sh                     the host from this checkout (needs node; a shim to its CLI)
#   scripts/install-linux.sh --exe <file>        the host as one executable: a local build (build/gjetr-live-bun,
#                                                or scripts/build-bun-exe.sh --version …) or a downloaded file
#   scripts/install-linux.sh --release <version> the executable from that GitHub release (0.3.2 or v0.3.2),
#                                                checked against the release's SHA256SUMS
#
#   1. ~/.local/bin/gjetr-live: the shim, or the executable itself (replaced whole, so a running host keeps its
#      old file until it restarts)
#   2. links an earlier install made to the desktop clients (local mode, the herdr mod), gone with
#      protocol v1, are removed
#   3. a systemd user unit for the host, written but not enabled:
#        systemctl --user enable --now gjetr-live
#      A host that already runs keeps running the old one: systemctl --user daemon-reload, then restart it.
set -eu
REPO_SLUG=nytafar/gjetr-live
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mode=source; exe=
case "${1:-}" in
'') ;;
--exe) mode=exe; exe=${2:?--exe needs a file} ;;
--release) mode=release; version=${2:?--release needs a version}; version=${version#v} ;;
*) echo "install-linux.sh [--exe <file> | --release <version>]" >&2; exit 2 ;;
esac
mkdir -p "$bin"

if [ "$mode" = release ]; then
	case $(uname -m) in x86_64) target=linux-x64 ;; *) echo "no release executable for $(uname -m) yet (linux-x64 only)" >&2; exit 1 ;; esac
	name="gjetr-host-$version-$target"
	tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
	url=${GJETR_RELEASE_URL:-https://github.com/$REPO_SLUG/releases/download/v$version}
	curl -fsSL -o "$tmp/$name" "$url/$name"
	curl -fsSL -o "$tmp/SHA256SUMS" "$url/SHA256SUMS"
	(cd "$tmp" && grep " $name\$" SHA256SUMS | sha256sum -c -) || { echo "$name does not match the release's SHA256SUMS" >&2; exit 1; }
	exe="$tmp/$name"
fi

if [ "$mode" = source ]; then
	cat > "$bin/.gjetr-live.new" <<SH
#!/bin/sh
exec node "$repo/apps/host/bin/gjetr-live.mjs" "\$@"
SH
else
	[ -f "$exe" ] || { echo "no such file: $exe" >&2; exit 1; }
	cp "$exe" "$bin/.gjetr-live.new"
fi
chmod +x "$bin/.gjetr-live.new"
mv -f "$bin/.gjetr-live.new" "$bin/gjetr-live"
if [ "$mode" = source ]; then echo "shim: $bin/gjetr-live"; else echo "executable: $bin/gjetr-live ($("$bin/gjetr-live" --version))"; fi

# The desktop clients went with protocol v1 (#37): links to them from an earlier install would dangle.
for link in "$bin/gjetr-live-local" "$HOME/.config/herdr-app/mods/gjetr-live"; do
	case "$(readlink "$link" 2>/dev/null)" in "$repo"/*) rm -f "$link" && echo "removed: $link" ;; esac
done

# The host starts codex, hc and claude by name: the unit's PATH has the folders they are in now.
path="$bin"
for c in codex hc claude; do
	d=$(dirname "$(command -v "$c" 2>/dev/null || echo /usr/bin/x)")
	case ":$path:" in *":$d:"*) ;; *) path="$path:$d" ;; esac
done
if [ "$mode" = source ]; then
	start="$(command -v node) $repo/apps/host/bin/gjetr-live.mjs serve"
	path="$path:$(dirname "$(command -v node)")"
else
	start="$bin/gjetr-live serve"
fi
for d in /usr/local/bin /usr/bin /bin; do case ":$path:" in *":$d:"*) ;; *) path="$path:$d" ;; esac; done

unit="$HOME/.config/systemd/user/gjetr-live.service"
mkdir -p "$(dirname "$unit")"
cat > "$unit" <<UNIT
[Unit]
Description=gjetr-live host (codex app-server + GPT-Live)
After=network-online.target

[Service]
ExecStart=$start
Environment=PATH=$path
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
echo "systemd unit: $unit (not enabled; systemctl --user enable --now gjetr-live)"
