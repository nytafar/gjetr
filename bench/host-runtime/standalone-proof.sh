#!/bin/bash
# Runs a host executable where no checkout and no runtime exists: under bubblewrap, /home is an empty tmpfs with only
# the executable and a fresh sandbox bound in, and PATH is /usr/bin:/bin (no node, no bun there on this machine).
# The host serves --fake on 127.0.0.1:$PORT; the caller's client reaches it through the shared network namespace.
#   standalone-proof.sh <executable> <port> <name> serve --fake      (then a client: node scripts/time-session-open.ts --endpoint "ws://127.0.0.1:<port>/v1#proof-<name>-local-token-0123456789")
set -euo pipefail
exe=$1 port=$2 name=$3
root=${PROOF_ROOT:-$HOME/scratch/gjetr-host-exp/proof}/$name
rm -rf "$root"; mkdir -p "$root"/{bin,sb/config,sb/state,sb/run,sb/cache}
cp "$exe" "$root/bin/host"
printf '{"listen":{"hosts":["127.0.0.1"],"port":%s},"sessions":{"hc":false}}\n' "$port" > "$root/sb/config/config.json"
echo "proof-$name-local-token-0123456789" > "$root/sb/run/local.token"; chmod 600 "$root/sb/run/local.token"
H=/home/proof
exec bwrap --die-with-parent --ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
  --ro-bind /etc /etc --proc /proc --dev /dev --tmpfs /tmp --tmpfs /home --tmpfs /run \
  --ro-bind /dev/null /usr/bin/node --tmpfs /usr/lib/node_modules \
  --bind "$root" $H --chdir $H --clearenv \
  --setenv HOME $H --setenv PATH /usr/bin:/bin \
  --setenv GJETR_LIVE_CONFIG_DIR $H/sb/config --setenv GJETR_LIVE_STATE_DIR $H/sb/state \
  --setenv GJETR_LIVE_RUNTIME_DIR $H/sb/run --setenv GJETR_LIVE_CACHE_DIR $H/sb/cache/gjetr-live \
  $H/bin/host "${@:4}"
