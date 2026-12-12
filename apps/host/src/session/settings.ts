// host.settings (design 05 4.5, 04 §6): «Krev trykk for godkjenning», off by default, kept in the
// state dir so a restart keeps it and CoS's hc guard can read it. Written whole (temp file, then
// rename); a file that cannot be read fails closed: the setting counts as on. Node only.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostSettingsStore } from './service.ts';

export const SETTINGS_FILE = 'host-settings.json';

/** The setting as the file says it: absent is off (the default); anything but a clear true/false is on. */
export function readRequireTap(path: string): { requireTap: boolean; error?: string } {
	if (!existsSync(path)) return { requireTap: false };
	try {
		const v = (JSON.parse(readFileSync(path, 'utf8')) as { requireTap?: unknown } | null)?.requireTap;
		if (typeof v === 'boolean') return { requireTap: v };
		return { requireTap: true, error: `requireTap is ${JSON.stringify(v)}, not true or false` };
	} catch (e) {
		return { requireTap: true, error: e instanceof Error ? e.message : String(e) };
	}
}

export function fileSettings(stateDir: string, log: (level: 'warn', msg: string) => void = () => {}): HostSettingsStore & { path: string } {
	const path = join(stateDir, SETTINGS_FILE);
	const read = readRequireTap(path);
	if (read.error) log('warn', `${path} could not be read (${read.error}); «Krev trykk for godkjenning» counts as on until it is set again`);
	let cur = { requireTap: read.requireTap };
	return {
		path,
		get: () => cur,
		set(v) {
			cur = { requireTap: v.requireTap };
			const tmp = `${path}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(cur) + '\n', { mode: 0o600 });
			renameSync(tmp, path);
		},
	};
}

/**
 * CoS's `hc`: a wrapper first on the PATH of the host's own App Server. With «Krev trykk» on it
 * refuses `keys` and `send` to a terminal that is blocked (waiting on an answer), so CoS cannot
 * answer an agent's dialog by typing; everything else goes to the real hc unchanged.
 */
export function cosHcWrapper(dir: string, realHc: string, settingsPath: string): string {
	mkdirSync(dir, { recursive: true });
	const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
	const script = `#!/bin/sh
# gjetr-live: CoS's hc. With «Krev trykk for godkjenning» on, keys and send to a
# terminal that waits on an answer are refused; all else runs the real hc.
real=${q(realHc)}
settings=${q(settingsPath)}
case "$1" in
keys|send)
	if [ -e "$settings" ] && ! grep -qx '{"requireTap":false}' "$settings"; then
		t=
		shift_done=0
		for a in "$@"; do
			if [ $shift_done = 0 ]; then shift_done=1; continue; fi
			case $a in -*) continue ;; esac
			t=$a; break
		done
		if [ -n "$t" ] && "$real" get "$t" 2>/dev/null | grep -q '"status":{[^}]*"state":"blocked"'; then
			echo "hc: $t venter på et svar, og «Krev trykk for godkjenning» er på. Lasse må svare i appen eller i varselet." >&2
			exit 3
		fi
	fi
	;;
esac
exec "$real" "$@"
`;
	const file = join(dir, 'hc');
	writeFileSync(file, script, { mode: 0o755 });
	chmodSync(file, 0o755);
	return file;
}
