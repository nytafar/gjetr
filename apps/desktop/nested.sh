#!/usr/bin/env bash
# A screen of its own that nobody sees: headless sway, to type into, resize and photograph the app without
# touching the desktop you sit at, locked or not.
#   ./nested.sh start [WxH] [scale]    ./nested.sh stop
#   ./nested.sh run <command…>         in the background there; prints its pid
#   ./nested.sh type <text>            ./nested.sh key [-M ctrl -M shift] <key>   (wtype's own words)
#   ./nested.sh mouse click <x> <y> | drag <x> <y> <x> <y> | scroll <lines> …      (cargo build --release -p gjetr-pointer)
#   ./nested.sh do <words…>            hands them to the app that runs there, as `gjetr-app <words…>` does
#   ./nested.sh size <W> <H>           resizes the app's window
#   ./nested.sh shot <file.png>        ./nested.sh msg <swaymsg arguments>
set -euo pipefail
dir="${GJETR_PROBE_DIR:-$HOME/scratch/linux-client}/nested"
mkdir -p "$dir"
mine="${WAYLAND_DISPLAY:-}"
there() {
  # shellcheck disable=SC1091
  . "$dir/env"
  # Never the desktop the caller sits at.
  if [ -z "${NESTED:-}" ] || [ "$NESTED" = "$mine" ] || ! kill -0 "$SWAY_PID" 2>/dev/null; then echo "no nested screen (./nested.sh start)" >&2; exit 1; fi
  export WAYLAND_DISPLAY="$NESTED" SWAYSOCK="$SOCK" DBUS_SESSION_BUS_ADDRESS="unix:path=$dir/bus" GJETR_APP_ID=no.nyta.gjetr.test
  unset DISPLAY HYPRLAND_INSTANCE_SIGNATURE
}
cmd=$1; shift
case $cmd in
start)
  cat >"$dir/config" <<C
output HEADLESS-1 mode ${1:-1400x900}@60Hz scale ${2:-1}
input * xkb_layout no
default_border none
focus_follows_mouse no
for_window [app_id=".*"] floating enable, move position 0 0
exec sh -c 'printf "NESTED=%s\nSOCK=%s\n" "\$WAYLAND_DISPLAY" "\$SWAYSOCK" >>"$dir/env"; touch "$dir/ready"'
C
  rm -f "$dir/ready"
  env -u WAYLAND_DISPLAY -u DISPLAY -u HYPRLAND_INSTANCE_SIGNATURE WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 \
    setsid sway -c "$dir/config" >"$dir/sway.log" 2>&1 &
  echo "SWAY_PID=$!" >"$dir/env"
  # A bus of its own: the app is not the one you use, and its notifications go to notes.py and not to your desktop.
  rm -f "$dir/bus"
  setsid dbus-daemon --session --nofork --nopidfile --address="unix:path=$dir/bus" >"$dir/bus.log" 2>&1 &
  echo "BUS_PID=$!" >>"$dir/env"
  for _ in {1..50}; do [ -e "$dir/ready" ] && break; sleep 0.1; done
  there; echo "$WAYLAND_DISPLAY"
  ;;
stop) there; kill "$SWAY_PID" "$BUS_PID"; rm -f "$dir/env" ;;
run) there; "$@" >"$dir/app.log" 2>&1 & echo $! ;;
# The keyboard is new to the app each time; without the pause it misses the first key. wtype puts each new
# letter on the next physical key, from Escape on; ten at a time stay on the row of digits.
mouse) there; "${CARGO_TARGET_DIR:-$dir/../target}/release/gjetr-pointer" "$(swaymsg -t get_outputs | jq -r '.[0].rect | "\(.width)x\(.height)"')" "$@" ;;
do) there; "${CARGO_TARGET_DIR:-$dir/../target}/release/gjetr-app" "$@" >>"$dir/app.log" 2>&1 ;;
type) there
  rest=$1
  while [ -n "$rest" ]; do
    part=${rest:0:10}; rest=${rest:10}
    wtype -s 200 -d 12 -- "$part"
  done ;;
key) there; wtype -s 200 "$@" -s 50 ;;
size) there; swaymsg -q "[app_id=\"no.nyta.gjetr.test\"] resize set $1 $2" ;;
shot) there; grim "$1" ;;
msg) there; swaymsg "$@" ;;
*) sed -n '2,8p' "$0"; exit 1 ;;
esac
