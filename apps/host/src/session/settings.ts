// host.settings (design 05 4.5, 04 §6): `requireTap` (require a tap for approval), off by default, kept in the
// state dir so a restart keeps it and CoS's hc guard can read it. Written whole (temp file, then
// rename); a file that cannot be read fails closed: the setting counts as on. Node only.
// Design 06 adds `parkAfterSec` (park the call after this much quiet; default 15, 0 = never) to the same file.
import { selfCommand } from '../assets.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface HostSettings {
	requireTap: boolean;
	/** Park the call after this much quiet (design 06): seconds; 0 = never. */
	parkAfterSec: number;
	/** The live provider per kind of line, and the ones offered for each; absent where the host offers no choice. */
	live?: LiveChoices;
	liveOptions?: Record<LiveKind, readonly string[]>;
}

export type LiveKind = 'cos' | 'codex' | 'claude';
export type LiveChoices = Record<LiveKind, string>;

export interface HostSettingsStore {
	get(): HostSettings;
	/** Changes the fields given and keeps the rest. */
	set(v: Partial<HostSettings>): void;
}

export const SETTINGS_FILE = 'host-settings.json';
/** `parkAfterSec` when the file does not say (design 06). */
export const DEFAULT_PARK_AFTER_SEC = 15;

/** parkAfterSec as the file says it: a whole number of seconds in 0..600, else the default. */
export function readParkAfterSec(path: string): number {
	try {
		const v = (JSON.parse(readFileSync(path, 'utf8')) as { parkAfterSec?: unknown } | null)?.parkAfterSec;
		return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 600 ? v : DEFAULT_PARK_AFTER_SEC;
	} catch {
		return DEFAULT_PARK_AFTER_SEC;
	}
}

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

/** The live providers the host offers per kind of line, and the ones it starts with (its config's). */
export interface LiveOffer {
	options: Record<LiveKind, readonly string[]>;
	start: LiveChoices;
}

/** The live choices as the file says them: each kind's, where the host offers it; else the one the host starts with. */
export function readLive(path: string, offer: LiveOffer): LiveChoices {
	let stored: Partial<Record<LiveKind, unknown>> = {};
	try {
		stored = (JSON.parse(readFileSync(path, 'utf8')) as { live?: Partial<Record<LiveKind, unknown>> } | null)?.live ?? {};
	} catch {
		// no file, or one that cannot be read: the host's own
	}
	const pick = (kind: LiveKind) => (typeof stored[kind] === 'string' && offer.options[kind].includes(stored[kind]) ? stored[kind] : offer.start[kind]);
	return { cos: pick('cos'), codex: pick('codex'), claude: pick('claude') };
}

export function fileSettings(stateDir: string, log: (level: 'warn', msg: string) => void = () => {}, live?: LiveOffer): HostSettingsStore & { path: string } {
	const path = join(stateDir, SETTINGS_FILE);
	const read = readRequireTap(path);
	if (read.error) log('warn', `${path} could not be read (${read.error}); requireTap counts as on until it is set again`);
	let cur: ReturnType<HostSettingsStore['get']> = {
		requireTap: read.requireTap, parkAfterSec: readParkAfterSec(path),
		...(live ? { live: readLive(path, live), liveOptions: live.options } : {}),
	};
	return {
		path,
		get: () => cur,
		set(v) {
			cur = { ...cur, requireTap: v.requireTap ?? cur.requireTap, parkAfterSec: v.parkAfterSec ?? cur.parkAfterSec, ...(v.live && cur.live ? { live: v.live } : {}) };
			const tmp = `${path}.${process.pid}.tmp`;
			// What the host offers is its own to say at each start, not the file's.
			const { liveOptions: _offered, ...stored } = cur;
			writeFileSync(tmp, JSON.stringify(stored) + '\n', { mode: 0o600 });
			renameSync(tmp, path);
		},
	};
}

/**
 * CoS's `hc`: a wrapper first on the PATH of the host's own App Server (04 §6). With `requireTap` on
 * (or its file unreadable) it refuses:
 * - `connect`, `exec`, `run` and `attach`, the ways around the checks below;
 * - `keys`, `send` and `interrupt` to a terminal that waits on an answer: hc's own status says
 *   `blocked`, or the host's session view has a card for it (`gjetr pending <addr>`, the
 *   service's view of blocked()); and to any terminal it cannot check (hc get or the host failing,
 *   or no terminal named).
 * Global flags before the subcommand are skipped, and hc's real arguments are parsed, with the
 * options that take values. Everything else goes to the real hc unchanged.
 *
 * This stops mistakes, not a determined CoS: CoS runs at full access as the same user and can reach
 * the real hc, the socket or the settings file around it. Real isolation needs a sandboxed CoS.
 */
export function cosHcWrapper(dir: string, realHc: string, settingsPath: string, cli: readonly string[] | null = null, self: readonly string[] = selfCommand()): string {
	mkdirSync(dir, { recursive: true });
	// The guard itself is the host's (hcGuard.ts, `gjetr __hc-guard`): this file only hands hc's arguments to it.
	const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
	const script = `#!/bin/sh
# gjetr: CoS's hc (apps/host/src/session/settings.ts). Generated; do not edit.
exec ${self.map(q).join(' ')} __hc-guard ${q(realHc)} ${q(settingsPath)} ${q(JSON.stringify(cli))} -- "$@"
`;
	const file = join(dir, 'hc');
	writeFileSync(file, script, { mode: 0o755 });
	chmodSync(file, 0o755);
	return file;
}
