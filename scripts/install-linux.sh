#!/bin/sh
# Installs gjetr-live for this user on Linux. Idempotent.
#   1. ~/.local/bin/gjetr-live: a shim to this checkout's CLI
#   2. links an earlier install made to the desktop clients (local mode, the herdr mod), gone with
#      protocol v1, are removed
#   3. a systemd user unit for the host, written but not enabled:
#        systemctl --user enable --now gjetr-live
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mkdir -p "$bin"
cat > "$bin/gjetr-live" <<SH
#!/bin/sh
exec node "$repo/apps/host/bin/gjetr-live.mjs" "\$@"
SH
chmod +x "$bin/gjetr-live"
echo "shim: $bin/gjetr-live"

# The desktop clients went with protocol v1 (#37): links to them from an earlier install would dangle.
for link in "$bin/gjetr-live-local" "$HOME/.config/herdr-app/mods/gjetr-live"; do
	case "$(readlink "$link" 2>/dev/null)" in "$repo"/*) rm -f "$link" && echo "removed: $link" ;; esac
done

unit="$HOME/.config/systemd/user/gjetr-live.service"
mkdir -p "$(dirname "$unit")"
cat > "$unit" <<UNIT
[Unit]
Description=gjetr-live host (codex app-server + GPT-Live)
After=network-online.target

[Service]
ExecStart=$(command -v node) $repo/apps/host/bin/gjetr-live.mjs serve
Environment=PATH=$bin:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT
echo "systemd unit: $unit (not enabled; systemctl --user enable --now gjetr-live)"
