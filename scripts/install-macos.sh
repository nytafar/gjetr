#!/bin/sh
# Installs gjetr-live for this user on macOS (untested on a Mac so far; see the README). Idempotent.
#   1. ~/.local/bin/gjetr-live shim, 2. both local clients built (Rust apps/local-rs, the default,
#      needs cargo and cmake; Electron apps/local),
#   3. a LaunchAgent for the host, written but not loaded:
#        launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/no.nyta.gjetr-live.plist
# Local mode: `gjetr-live local` (global key Control+Alt+Space; macOS asks for microphone access once,
# for the terminal that runs it). `gjetr-live local --electron` runs the Electron client instead.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mkdir -p "$bin"
printf '#!/bin/sh\nexec node "%s/apps/host/bin/gjetr-live.mjs" "$@"\n' "$repo" > "$bin/gjetr-live"
chmod +x "$bin/gjetr-live"
(cd "$repo" && npm run build -w @gjetr-live/local >/dev/null)
if command -v cargo >/dev/null 2>&1; then
	cargo build --release --quiet --manifest-path "$repo/apps/local-rs/Cargo.toml"
	ln -sfn "$repo/apps/local-rs/target/release/gjetr-live-local" "$bin/gjetr-live-local"
	echo "built: apps/local-rs (Rust local client): $bin/gjetr-live-local"
else
	echo "cargo not found: gjetr-live local runs the Electron client until apps/local-rs is built"
fi
logs="$HOME/Library/Logs/gjetr-live"
mkdir -p "$logs" "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/no.nyta.gjetr-live.plist"
cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>no.nyta.gjetr-live</string>
  <key>ProgramArguments</key>
  <array><string>$(command -v node)</string><string>$repo/apps/host/bin/gjetr-live.mjs</string><string>serve</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$bin:$(dirname "$(command -v node)"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>StandardOutPath</key><string>$logs/host.log</string>
  <key>StandardErrorPath</key><string>$logs/host.log</string>
</dict>
</plist>
PLIST
echo "shim: $bin/gjetr-live"
echo "LaunchAgent: $plist (not loaded)"
