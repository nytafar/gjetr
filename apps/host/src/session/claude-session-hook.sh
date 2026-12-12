#!/bin/sh
# obsidian-herdr session hook, written by the Herdr plugin for Obsidian.
# OBSIDIAN_HERDR_HOOK_VERSION=1
# Claude Code runs it on SessionStart. Inside a herdr-core terminal it labels
# the terminal with this session: obsidian-herdr.session={"v":1,"session":...,
# "pid":...,"transcript":...}. The plugin's remove deletes this file and its
# settings entry, and reinstalling overwrites it: add your own hooks beside it.

input=$(cat 2>/dev/null)

# Only in a herdr-core terminal.
[ -n "$HC_TERMINAL_ID" ] || exit 0

# Claude's own pid. The plugin accepts the label only while it is the
# terminal's foreground pid.
pid=$CLAUDE_PID
[ -n "$pid" ] || pid=$PPID
case $pid in '' | *[!0-9]*) exit 0 ;; esac

# Only the terminal's own agent: a Claude started by another one, from its
# tool shell, has no terminal and so is not in the foreground process group.
# Unknown counts as yes, and the plugin's pid check still holds.
if [ -r "/proc/$pid/stat" ]; then
	groups=$(awk '{ sub(/.*\) /, ""); print $3, $6 }' "/proc/$pid/stat" 2>/dev/null)
else
	groups=$(ps -o pgid= -o tpgid= -p "$pid" 2>/dev/null)
fi
set -f
set -- $groups
set +f
if [ $# -eq 2 ] && [ "$1" != "$2" ]; then exit 0; fi

hc=$(command -v hc 2>/dev/null || command -v herdr-core 2>/dev/null) || hc=$HOME/.local/bin/herdr-core
[ -x "$hc" ] || exit 0

# A small JSON reader: top-level string fields, escapes decoded, nested values
# skipped whole. A value with a control character or a \u escape is refused.
label=$(printf '%s\n' "$input" | LC_ALL=C awk -v pid="$pid" '
function ws() { while (i <= n && index(" \t\r\n", substr(s, i, 1)) > 0) i++ }
function str(   c, out) {
	i++; out = ""
	while (i <= n) {
		c = substr(s, i, 1)
		if (c == "\"") { i++; return out }
		if (c == "\\") {
			i++; c = substr(s, i, 1)
			if (c == "\"" || c == "\\" || c == "/") out = out c
			else bad = 1
			i++; continue
		}
		if (c < " ") bad = 1
		out = out c; i++
	}
	err = 1; return out
}
function skip(   c, d) {
	c = substr(s, i, 1)
	if (c == "\"") { str(); return }
	if (c == "{" || c == "[") {
		d = 0
		while (i <= n) {
			c = substr(s, i, 1)
			if (c == "\"") { str(); continue }
			if (c == "{" || c == "[") d++
			else if (c == "}" || c == "]") { d--; if (d == 0) { i++; return } }
			i++
		}
		err = 1; return
	}
	while (i <= n && index(",}] \t\r\n", substr(s, i, 1)) == 0) i++
}
function esc(v,   k, c, out) {
	out = ""
	for (k = 1; k <= length(v); k++) {
		c = substr(v, k, 1)
		if (c == "\"" || c == "\\") out = out "\\"
		out = out c
	}
	return out
}
{ s = s $0 "\n" }
END {
	n = length(s); i = 1; err = 0
	ws(); if (substr(s, i, 1) != "{") exit
	i++
	while (!err) {
		ws(); ch = substr(s, i, 1)
		if (ch == "}") break
		if (ch != "\"") exit
		key = str(); ws()
		if (substr(s, i, 1) != ":") exit
		i++; ws()
		if (substr(s, i, 1) == "\"") {
			bad = 0; got = str()
			if (bad) lit[key] = "?"; else val[key] = got
		} else { st = i; skip(); lit[key] = substr(s, st, i - st) }
		ws(); ch = substr(s, i, 1)
		if (ch == ",") { i++; continue }
		if (ch == "}") break
		exit
	}
	if (err) exit
	if (val["hook_event_name"] != "SessionStart") exit
	# A subagent, skipped the way herdr skips it.
	if (val["agent_id"] != "") exit
	if (("agent_id" in lit) && lit["agent_id"] != "null" && lit["agent_id"] != "false") exit
	if (val["session_id"] == "" || val["transcript_path"] == "") exit
	printf "{\"v\":1,\"session\":\"%s\",\"pid\":%s,\"transcript\":\"%s\"}", esc(val["session_id"]), pid, esc(val["transcript_path"])
}')
[ -n "$label" ] || exit 0

"$hc" label "$HC_TERMINAL_ID" "obsidian-herdr.session=$label" >/dev/null 2>&1
exit 0
