#!/usr/bin/env bash
# Runs a command as a floating window on a workspace that is showing, without taking the focus
# (Hyprland 0.57's Lua dispatch). Prints what it wrote. A window that does not show gets no frames.
#   WS=13 ./on-screen.sh <seconds> <command…>
set -euo pipefail
secs=$1; shift
out=$(mktemp)
printf -v cmd '%q ' "$@"
vars=""
for v in GSK_RENDERER GDK_BACKEND GDK_DEBUG GSK_DEBUG GDK_DISABLE WAYLAND_DEBUG GJETR_LOG; do [ -n "${!v:-}" ] && vars+="$v=${!v} "; done
script=$(mktemp)
printf 'cd %q\n%s%s >%q 2>&1\necho EXIT >>%q\n' "$PWD" "$vars" "$cmd" "$out" "$out" >"$script"
hyprctl dispatch "hl.dsp.exec_cmd('bash $script', {workspace='${WS:-13} silent', float=true, no_initial_focus=true})" >/dev/null
for ((i = 0; i < secs * 5; i++)); do grep -q '^EXIT$' "$out" && break; sleep 0.2; done
grep -v '^EXIT$' "$out" || true; grep -q '^EXIT$' "$out" || echo "still running after ${secs}s"
rm -f "$script"
