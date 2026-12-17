#!/bin/sh
# Installs gjetr-live for this user on macOS (untested on a Mac so far; see the README). Idempotent.
#   1. ~/.local/bin/gjetr-live shim (a link to the local-mode client from an earlier install goes: the
#      desktop clients went with protocol v1),
#   2. a LaunchAgent for the host, written but not loaded:
#        launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/no.nyta.gjetr-live.plist
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd -P)
bin="$HOME/.local/bin"
mkdir -p "$bin"
printf '#!/bin/sh\nexec node "%s/apps/host/bin/gjetr-live.mjs" "$@"\n' "$repo" > "$bin/gjetr-live"
chmod +x "$bin/gjetr-live"
case "$(readlink "$bin/gjetr-live-local" 2>/dev/null)" in "$repo"/*) rm -f "$bin/gjetr-live-local" ;; esac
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
