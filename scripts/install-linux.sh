#!/bin/sh
# Installs gjetr for this user on Linux. Idempotent.
#
#   scripts/install-linux.sh                     the host from this checkout, run by Bun when there is one, else by
#                                                Node 24+ (`git pull` + restart to run what changed)
#   scripts/install-linux.sh --node              the same, run by Node even when there is a Bun
#   scripts/install-linux.sh --exe <file>        the host as one executable: a local build (build/gjetr-bun,
#                                                or scripts/build-bun-exe.sh --version …) or a downloaded file
#   scripts/install-linux.sh --release <version> the executable from that GitHub release (0.3.2 or v0.3.2),
#                                                checked against the release's SHA256SUMS
#
#   1. ~/.local/bin/gjetr: a link to the checkout's CLI (its first line picks Bun or Node each time it runs;
#      GJETR_RUNTIME=node picks Node), or the executable itself (replaced whole, so a running host keeps its
#      old file until it restarts), and ~/.local/bin/gjetr-live, the name before the rename, as a link to it
#   2. links an earlier install made to the desktop clients (local mode, the herdr mod), gone with
#      protocol v1, are removed
#   3. a systemd user unit for the host, gjetr.service, written but not enabled:
#        systemctl --user enable --now gjetr
#      A host that already runs keeps running the old one: systemctl --user daemon-reload, then restart it.
#      gjetr.service conflicts with gjetr-live.service (the name before the rename), so systemd stops that one
#      when this one starts and never runs both. The first start moves the old folders over (platform.ts).
set -eu
REPO_SLUG=nytafar/gjetr
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mode=source; exe=; runtime=
case "${1:-}" in
'') ;;
--node) runtime=node ;;
--bun) runtime=bun ;; # the default when there is a Bun; kept for the installs that named it
--exe) mode=exe; exe=${2:?--exe needs a file} ;;
--release) mode=release; version=${2:?--release needs a version}; version=${version#v} ;;
*) echo "install-linux.sh [--node | --exe <file> | --release <version>]" >&2; exit 2 ;;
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
	# The unit's runtime by its own path: a version manager's shim needs its shell, which systemd has not.
	# The runtime says where it is itself, through whatever version manager put it on PATH (mise, asdf, volta).
	where() { command -v "$1" >/dev/null 2>&1 && "$1" -e 'console.log(process.execPath)' 2>/dev/null || true; }
	run=; [ "$runtime" = node ] || run=$(where bun)
	if [ -n "$run" ]; then runtime=bun; else runtime=node; run=$(where node); fi
	# Bun as gjetr.mjs starts it: no .env or bunfig.toml from the working folder.
	flags=; [ "$runtime" = bun ] && flags=" --no-env-file --config=/dev/null"
	[ -x "$run" ] || { echo "neither bun nor node found: install one (Bun 1.4.5, or Node 24 or newer)" >&2; exit 1; }
	rm -f "$bin/.gjetr.new"
	ln -s "$repo/apps/host/bin/gjetr.mjs" "$bin/.gjetr.new"
else
	[ -f "$exe" ] || { echo "no such file: $exe" >&2; exit 1; }
	rm -f "$bin/.gjetr.new" # a link an interrupted source install left: cp would write through it
	cp "$exe" "$bin/.gjetr.new"
	chmod +x "$bin/.gjetr.new"
fi
mv -Tf "$bin/.gjetr.new" "$bin/gjetr"
if [ "$mode" = source ]; then echo "link: $bin/gjetr -> $repo/apps/host/bin/gjetr.mjs (the host runs on $runtime: $run)"; else echo "executable: $bin/gjetr ($("$bin/gjetr" --version))"; fi
# The old name stays callable (the CoS's harness and hc wrapper call it). Replaced whole, as above.
ln -sfn gjetr "$bin/.gjetr-live.new" && mv -Tf "$bin/.gjetr-live.new" "$bin/gjetr-live"
echo "link: $bin/gjetr-live -> gjetr"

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
	start="$run$flags $repo/apps/host/bin/gjetr.mjs serve"
	path="$path:$(dirname "$run")"
	# Node too, when there is one: what the host starts may be a node script (codex from npm).
	node=$(command -v node 2>/dev/null || true)
	[ -n "$node" ] && case ":$path:" in *":$(dirname "$node"):"*) ;; *) path="$path:$(dirname "$node")" ;; esac
else
	start="$bin/gjetr serve"
fi
for d in /usr/local/bin /usr/bin /bin; do case ":$path:" in *":$d:"*) ;; *) path="$path:$d" ;; esac; done

unit="$HOME/.config/systemd/user/gjetr.service"
mkdir -p "$(dirname "$unit")"
cat > "$unit" <<UNIT
[Unit]
Description=gjetr host (codex app-server + GPT-Live)
After=network-online.target gjetr-live.service
Conflicts=gjetr-live.service

[Service]
ExecStart=$start
Environment=PATH=$path
Restart=on-failure
RestartSec=5
# 78: it would not take over the old folders (the journal says why); retrying would not change that.
RestartPreventExitStatus=78

[Install]
WantedBy=default.target
UNIT
echo "systemd unit: $unit (not enabled; systemctl --user enable --now gjetr)"
if [ -e "$HOME/.config/systemd/user/gjetr-live.service" ]; then
	echo "gjetr-live.service from before the rename is still there: systemctl --user daemon-reload &&"
	echo "  systemctl --user disable --now gjetr-live && systemctl --user enable --now gjetr"
	[ -d "$HOME/.config/systemd/user/gjetr-live.service.d" ] && echo "  (its drop-ins in gjetr-live.service.d/ apply to the old unit only: move what you still want to gjetr.service.d/)"
fi
# Folders set in the old unit's drop-ins would not reach gjetr.service: the host would look in the default
# places, and start without those pairings. Say so loudly; the files are the user's to move.
old_dirs=$(grep -lsE '(GJETR_LIVE_|GJETR_)(CONFIG|STATE|RUNTIME)_DIR|XDG_(CONFIG|STATE|RUNTIME)_' "$HOME/.config/systemd/user/gjetr-live.service.d/"*.conf 2>/dev/null || true)
if [ -n "$old_dirs" ]; then
	echo "WARNING: these drop-ins of gjetr-live.service set the host's folders, and gjetr.service does not read them:" >&2
	echo "$old_dirs" | sed 's/^/  /' >&2
	echo "  Copy them to $HOME/.config/systemd/user/gjetr.service.d/ before you enable gjetr." >&2
fi
