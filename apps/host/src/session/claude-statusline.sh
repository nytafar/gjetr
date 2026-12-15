#!/bin/sh
# gjetr-live statusline forwarder (apps/host/src/session/statusline.ts). Written by
# `gjetr-live statusline install`; `gjetr-live statusline remove` takes it away again. Do not edit.
# GJETR_LIVE_STATUSLINE_VERSION=1
#
# Copies what Claude Code sends the statusline into the host's spool, one file per config dir, and
# then runs the statusline that was there before (if any) with the same input. Parses nothing,
# never waits on the host, and never fails the statusline when the spool cannot be written.
spool=@SPOOL@
chain=@CHAIN@
input=$(cat)
dir=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
(
	umask 077
	mkdir -p "$spool" || exit 0
	name=$(printf '%s' "$dir" | cksum | cut -d ' ' -f 1)
	tmp="$spool/.$name.$$"
	if printf '%s\n%s\n%s\n' "$dir" "$(date +%s)" "$input" >"$tmp"; then
		mv -f "$tmp" "$spool/$name" || rm -f "$tmp"
	else
		rm -f "$tmp"
	fi
) >/dev/null 2>&1
if [ -s "$chain" ]; then
	printf '%s\n' "$input" | sh "$chain"
fi
