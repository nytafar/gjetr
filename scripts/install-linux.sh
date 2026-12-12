#!/bin/sh
# Installs gjetr-live for this user on Linux. Idempotent.
#   1. ~/.local/bin/gjetr-live: a shim to this checkout's CLI
#   2. both local-mode clients are built: the Rust one (apps/local-rs, the default; needs cargo,
#      cmake and ALSA headers) and the Electron one (apps/local); ~/.local/bin/gjetr-live-local
#      links to the Rust binary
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

(cd "$repo" && npm run build -w @gjetr-live/local >/dev/null) && echo "built: apps/local (Electron local client: gjetr-live local --electron)"
if command -v cargo >/dev/null 2>&1; then
	cargo build --release --quiet --manifest-path "$repo/apps/local-rs/Cargo.toml"
	ln -sfn "$repo/apps/local-rs/target/release/gjetr-live-local" "$bin/gjetr-live-local"
	echo "built: apps/local-rs (Rust local client, the default for gjetr-live local): $bin/gjetr-live-local"
else
	echo "cargo not found: gjetr-live local runs the Electron client until apps/local-rs is built"
fi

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
