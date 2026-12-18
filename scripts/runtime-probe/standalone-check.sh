#!/bin/sh
# Does a host executable work standalone? Copies it out of the repo, then runs it in a user+mount namespace
# where the code folders, every Node and Bun install and the node/bun commands are hidden (empty tmpfs, or
# /dev/null over the command), with an empty environment and PATH=/usr/bin:/bin. It serves `--fake` on PORT
# with its own config, state, runtime and cache dirs, a client (Node, outside) opens the sessions, and it
# prints what the process maps and keeps open, then checks --version, pair, devices, status.
#
#   scripts/runtime-probe/standalone-check.sh <executable> <port> [sandbox-dir]
set -eu
exe=$(realpath "$1"); port=$2
repo=$(cd "$(dirname "$0")/../.." && pwd)
box=${3:-$(mktemp -d /tmp/gjetr-standalone.XXXXXX)}
mkdir -p "$box/bin" "$box/home" "$box/config" "$box/state" "$box/run" "$box/cache"
cp "$exe" "$box/bin/"; bin="$box/bin/$(basename "$exe")"
printf '{"listen":{"hosts":["127.0.0.1"],"port":%s},"sessions":{"hc":false}}\n' "$port" > "$box/config/config.json"
cat > "$box/hide.sh" <<HIDE
#!/bin/sh
set -e
for d in "$HOME/code" "$HOME/.local/share/mise" "$HOME/.bun" "$HOME/.npm" "$HOME/.nvm" /usr/lib/node_modules /usr/local/lib/node_modules; do [ -d "\$d" ] && mount -t tmpfs none "\$d"; done
for f in /usr/bin/node /usr/bin/bun /usr/local/bin/node /usr/local/bin/bun; do [ -e "\$f" ] && mount --bind /dev/null "\$f"; done
echo "hidden: node=\$(command -v node || echo none) bun=\$(command -v bun || echo none) repo-visible=\$([ -e "$repo/package.json" ] && echo yes || echo no)" >&2
exec "\$@"
HIDE
chmod +x "$box/hide.sh"
run() { (cd "$box" && unshare --user --map-root-user --mount env -i HOME="$box/home" PATH=/usr/bin:/bin GJETR_LIVE_CONFIG_DIR="$box/config" GJETR_LIVE_STATE_DIR="$box/state" GJETR_LIVE_RUNTIME_DIR="$box/run" XDG_CACHE_HOME="$box/cache" "$box/hide.sh" "$bin" "$@"); }

run serve --fake > "$box/out" 2> "$box/err" &
i=0; while [ ! -f "$box/run/local.endpoint" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i + 1)); done
cat "$box/err"
pid=$(pgrep -f "^$bin serve" | head -1)
echo "== client: sessions"; (cd "$repo" && timeout 60 node scripts/time-session-open.ts --endpoint "$(cat "$box/run/local.endpoint")" > "$box/client" 2>&1) || echo "client failed: $(tail -3 "$box/client")"; head -3 "$box/client"
echo "== process tree executables"; for p in $pid $(pgrep -P "$pid" || true); do readlink "/proc/$p/exe"; done | sort -u
echo "== mapped files"; awk '$6 ~ /^\// {print $6}' "/proc/$pid/maps" | sort -u
echo "== open files"; ls -l "/proc/$pid/fd" | awk '{print $NF}' | grep '^/' | sort -u || true
echo "== --version"; run --version 2>/dev/null
echo "== pair"; run pair --name standalone-check --json 2>/dev/null | sed -E 's/#[^"]+/#<token>/'
echo "== devices ls"; run devices ls 2>/dev/null
echo "== status"; run status 2>/dev/null | head -4
echo "== devices rm"; run devices rm standalone-check 2>/dev/null
kill "$pid"; wait
echo "== unpacked: $(ls "$box/cache/gjetr-live/assets")  sandbox: $box"
