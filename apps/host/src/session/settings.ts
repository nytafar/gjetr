// host.settings (design 05 4.5, 04 §6): `requireTap` (require a tap for approval), off by default, kept in the
// state dir so a restart keeps it and CoS's hc guard can read it. Written whole (temp file, then
// rename); a file that cannot be read fails closed: the setting counts as on. Node only.
// Design 06 adds `parkAfterSec` (park the call after this much quiet; default 15, 0 = never) to the same file.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostSettingsStore } from './service.ts';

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

export function fileSettings(stateDir: string, log: (level: 'warn', msg: string) => void = () => {}): HostSettingsStore & { path: string } {
	const path = join(stateDir, SETTINGS_FILE);
	const read = readRequireTap(path);
	if (read.error) log('warn', `${path} could not be read (${read.error}); requireTap counts as on until it is set again`);
	let cur = { requireTap: read.requireTap, parkAfterSec: readParkAfterSec(path) };
	return {
		path,
		get: () => cur,
		set(v) {
			cur = { requireTap: v.requireTap ?? cur.requireTap, parkAfterSec: v.parkAfterSec ?? cur.parkAfterSec };
			const tmp = `${path}.${process.pid}.tmp`;
			writeFileSync(tmp, JSON.stringify(cur) + '\n', { mode: 0o600 });
			renameSync(tmp, path);
		},
	};
}

/**
 * CoS's `hc`: a wrapper first on the PATH of the host's own App Server (04 §6). With `requireTap` on
 * (or its file unreadable) it refuses:
 * - `connect`, `exec`, `run` and `attach`, the ways around the checks below;
 * - `keys`, `send` and `interrupt` to a terminal that waits on an answer: hc's own status says
 *   `blocked`, or the host's session view has a card for it (`gjetr-live pending <addr>`, the
 *   service's view of blocked()); and to any terminal it cannot check (hc get or the host failing,
 *   or no terminal named).
 * Global flags before the subcommand are skipped, and hc's real arguments are parsed, with the
 * options that take values. Everything else goes to the real hc unchanged.
 *
 * This stops mistakes, not a determined CoS: CoS runs at full access as the same user and can reach
 * the real hc, the socket or the settings file around it. Real isolation needs a sandboxed CoS.
 */
export function cosHcWrapper(dir: string, realHc: string, settingsPath: string, cli: readonly string[] | null = null, node = process.execPath): string {
	mkdirSync(dir, { recursive: true });
	const script = `#!${node}
'use strict';
// gjetr-live: CoS's hc (apps/host/src/session/settings.ts). Generated; do not edit.
const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const REAL = ${JSON.stringify(realHc)};
const SETTINGS = ${JSON.stringify(settingsPath)};
const CLI = ${JSON.stringify(cli)};
const args = process.argv.slice(2);
const pass = () => {
	const r = spawnSync(REAL, args, { stdio: 'inherit' });
	process.exit(r.status ?? 1);
};
// Absent: off (the default). A clear false: off. Anything else, unreadable included: on.
const requireTap = () => {
	if (!existsSync(SETTINGS)) return false;
	try {
		return JSON.parse(readFileSync(SETTINGS, 'utf8'))?.requireTap !== false;
	} catch {
		return true;
	}
};
if (!requireTap()) pass();
const refuse = (why) => {
	process.stderr.write('hc: ' + why + ' Require tap for approval is on, so the user must answer in the app or the notification.\\n');
	process.exit(3);
};
// hc's global flags (--json, -V, --version, --licenses, -h) take no values.
let i = 0;
while (i < args.length && args[i].startsWith('-')) i++;
const sub = args[i];
const rest = args.slice(i + 1);
if (['connect', 'exec', 'run', 'attach'].includes(sub)) refuse('hc ' + sub + ' is closed to the CoS.');
// The options of keys, send and interrupt that take a value (hc 0.1: send --if/--timeout, interrupt --timeout).
const VALUED = { keys: [], send: ['--if', '--timeout'], interrupt: ['--timeout'] };
if (Object.prototype.hasOwnProperty.call(VALUED, sub)) {
	let target;
	for (let j = 0; j < rest.length; j++) {
		const a = rest[j];
		if (a === '--') {
			target = rest[j + 1];
			break;
		}
		if (a.startsWith('--')) {
			if (!a.includes('=') && VALUED[sub].includes(a)) j++;
			continue;
		}
		if (a.startsWith('-') && a.length > 1) continue;
		target = a;
		break;
	}
	if (!target) refuse('hc ' + sub + ' without a terminal cannot be checked.');
	const g = spawnSync(REAL, ['get', '--json', target], { encoding: 'utf8' });
	let term = null;
	try {
		term = g.status === 0 ? JSON.parse(g.stdout) : null;
	} catch {}
	if (!term) refuse(target + ' cannot be checked (hc get failed).');
	if (term.status && term.status.state === 'blocked') refuse(target + ' is waiting on an answer.');
	if (CLI) {
		const p = spawnSync(CLI[0], [...CLI.slice(1), 'pending', String(term.address || target), '--json'], { encoding: 'utf8', timeout: 20000 });
		let waiting = null;
		try {
			waiting = p.status === 0 ? JSON.parse(p.stdout) : null;
		} catch {}
		if (!Array.isArray(waiting)) refuse(target + ' cannot be checked with the host.');
		if (waiting.length) refuse(target + ' is waiting on an answer (' + String(waiting[0].request && waiting[0].request.id) + '); use gjetr-live answer.');
	}
}
pass();
`;
	const file = join(dir, 'hc');
	writeFileSync(file, script, { mode: 0o755 });
	chmodSync(file, 0o755);
	return file;
}
