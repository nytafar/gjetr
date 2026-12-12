#!/bin/sh
# Installs gjetr-live for this user on Linux. Idempotent.
#   1. ~/.local/bin/gjetr-live: a shim to this checkout's CLI
#   2. the local-mode client is built (apps/local)
#   3. the herdr mod: ~/.config/herdr-app/mods/gjetr-live -> apps/herdr-mod/mod (if Herdr is installed)
#   4. a systemd user unit for the host, written but not enabled:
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

(cd "$repo" && npm run build -w @gjetr-live/local >/dev/null) && echo "built: apps/local"

if [ -d "$HOME/.config/herdr-app" ]; then
	mkdir -p "$HOME/.config/herdr-app/mods"
	ln -sfn "$repo/apps/herdr-mod/mod" "$HOME/.config/herdr-app/mods/gjetr-live"
	echo "herdr mod: palette 'Gjetr Live'"
fi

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
