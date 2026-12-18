// Platform differences in one place (design 02, 4.9).
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, symlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const mac = process.platform === 'darwin';

/** The folder name under each base directory. Not plain `gjetr`: the Omarchy plugin (gjetr-omarchy) has ~/.config/gjetr and ~/.local/state/gjetr. */
export const APP_DIR = 'gjetr-host';
/** The name before the rename (0.4.0 and older): its folders are taken over by `serve` (takeOverOldDirs). */
export const OLD_APP_DIR = 'gjetr-live';

/** `GJETR_<name>`, or the old `GJETR_LIVE_<name>` while that is still set somewhere. */
export function env(name: string, e: NodeJS.ProcessEnv = process.env): string | undefined {
	return e[`GJETR_${name}`] || e[`GJETR_LIVE_${name}`] || undefined;
}

/** The base folders the named folders sit in, on this OS. */
interface Bases {
	config: string;
	state: string;
	cache: string;
	runtime: string | null;
}

function bases(e: NodeJS.ProcessEnv, home: string, onMac: boolean): Bases {
	if (onMac) return { config: join(home, 'Library', 'Application Support'), state: join(home, 'Library', 'Application Support'), cache: join(home, 'Library', 'Caches'), runtime: null };
	return {
		config: e.XDG_CONFIG_HOME ?? join(home, '.config'),
		state: e.XDG_STATE_HOME ?? join(home, '.local', 'state'),
		cache: e.XDG_CACHE_HOME ?? join(home, '.cache'),
		runtime: e.XDG_RUNTIME_DIR ?? null,
	};
}

export interface Dirs {
	config: string;
	state: string;
	cache: string;
	runtime: string;
}

/**
 * The host's folders for this environment. `fixed` (a `serve` that has taken the old folders over): the new
 * names only. Otherwise the new folder, or the old one while only that exists, so a command beside a running
 * 0.4.0 host (`gjetr status`, `pending`, the hc guard) reads its folders and never moves or makes anything.
 * The runtime folder is the one whose host left an endpoint, new before old.
 */
export function resolveDirs(e: NodeJS.ProcessEnv, home: string, onMac: boolean, fixed: boolean): Dirs {
	const b = bases(e, home, onMac);
	const pick = (base: string) => {
		const dir = join(base, APP_DIR);
		if (fixed || existsSync(dir)) return dir;
		const old = join(base, OLD_APP_DIR);
		return existsSync(old) ? old : dir;
	};
	const cache = env('CACHE_DIR', e) ?? join(b.cache, APP_DIR);
	if (onMac) {
		// One folder holds both: config at its top, state in state/ (as in 0.4.0, also when only CONFIG_DIR is set).
		const support = pick(b.config);
		const state = env('STATE_DIR', e) ?? join(support, 'state');
		return { config: env('CONFIG_DIR', e) ?? support, state, cache, runtime: env('RUNTIME_DIR', e) ?? join(state, 'run') };
	}
	const state = env('STATE_DIR', e) ?? pick(b.state);
	let runtime = env('RUNTIME_DIR', e);
	if (!runtime && b.runtime) {
		const dir = join(b.runtime, APP_DIR);
		const old = join(b.runtime, OLD_APP_DIR);
		runtime = fixed || existsSync(join(dir, 'local.endpoint')) ? dir : existsSync(join(old, 'local.endpoint')) ? old : pick(b.runtime);
	}
	return { config: env('CONFIG_DIR', e) ?? pick(b.config), state, cache, runtime: runtime ?? join(state, 'run') };
}

/** Set once `serve` has taken the old folders over: from then on only the new names are used. */
let serving = false;

const dirs = () => resolveDirs(process.env, homedir(), mac, serving);

export function configDir(): string {
	return dirs().config;
}

export function stateDir(): string {
	return dirs().state;
}

/** Where a standalone executable unpacks its files (assets.ts); safe to delete. Never taken over: a fresh one is unpacked. */
export function cacheDir(): string {
	return dirs().cache;
}

export function runtimeDir(): string {
	return dirs().runtime;
}

/**
 * The folders that hold what must survive (pairings, devices, CoS state, settings), new name and old. On a
 * Mac one folder holds config and state, so it is taken over unless both are set by the environment.
 */
export function keptDirs(e: NodeJS.ProcessEnv, home: string, onMac: boolean): { what: string; dir: string; old: string }[] {
	const b = bases(e, home, onMac);
	const out: { what: string; dir: string; old: string }[] = [];
	if (onMac) {
		if (!(env('CONFIG_DIR', e) && env('STATE_DIR', e))) out.push({ what: 'config and state', dir: join(b.config, APP_DIR), old: join(b.config, OLD_APP_DIR) });
		return out;
	}
	if (!env('CONFIG_DIR', e)) out.push({ what: 'config', dir: join(b.config, APP_DIR), old: join(b.config, OLD_APP_DIR) });
	if (!env('STATE_DIR', e)) out.push({ what: 'state', dir: join(b.state, APP_DIR), old: join(b.state, OLD_APP_DIR) });
	return out;
}

export interface Moved {
	from: string;
	to: string;
	/** Whether a link to `to` now stands at `from`. */
	linked: boolean;
}

export type TakeOver = { ok: true; moved: Moved[] } | { ok: false; why: string };

export interface TakeOverOptions {
	/** How long to wait for the old host to stop answering before refusing (a stop still under way). */
	waitMs?: number;
	link?: (target: string, path: string) => void;
}

/**
 * Before `serve`: moves each old-named folder (config, state) to its new name and leaves a link at the old
 * path, so a rolled-back 0.4.0 host and anything else that still names the old path find the same files.
 * Refuses, and moves nothing, when anything is unclear: both folders hold files, the old path is a link
 * somewhere else, or the old host still answers on its endpoint. Nothing is ever deleted except an empty
 * new folder.
 */
export async function takeOverOldDirs(
	e: NodeJS.ProcessEnv = process.env,
	home = homedir(),
	onMac = mac,
	alive = oldHostAlive,
	opts: TakeOverOptions = {},
): Promise<TakeOver> {
	const { waitMs = 10_000, link = symlinkSync } = opts;
	const todo: { what: string; dir: string; old: string }[] = [];
	for (const k of keptDirs(e, home, onMac)) {
		const old = lstatOrNull(k.old);
		if (!old) continue;
		if (old.isSymbolicLink()) {
			const to = realOrNull(k.dir);
			if (to !== null && realOrNull(k.old) === to) continue; // taken over before
			return { ok: false, why: `${k.old} is a link, but not to ${k.dir}. Move or remove one of them by hand, then start again.` };
		}
		if (!old.isDirectory()) return { ok: false, why: `${k.old} is not a folder. Move or remove it by hand, then start again.` };
		const cur = lstatOrNull(k.dir);
		if (cur && !(cur.isDirectory() && !cur.isSymbolicLink() && readdirSync(k.dir).length === 0)) {
			return {
				ok: false,
				why: `both ${k.old} (the ${k.what} folder from before the rename) and ${k.dir} exist. Nothing was moved and nothing started. Keep the one that holds your pairings and settings, move the other away, then start again.`,
			};
		}
		todo.push(k);
	}
	if (!todo.length) {
		serving = true;
		return { ok: true, moved: [] };
	}
	const at = oldEndpoint(e, home, onMac);
	if (at) {
		// A stop that systemd runs beside this start may still be closing the old host: give it a moment.
		const until = Date.now() + waitMs;
		while (await alive(at)) {
			if (Date.now() >= until) {
				return { ok: false, why: `the host from before the rename still answers at ${at}. Stop it first (systemctl --user stop gjetr-live), then start again.` };
			}
			await new Promise((r) => setTimeout(r, 500));
		}
	}
	const moved: Moved[] = [];
	const done = () => (moved.length ? `; already moved: ${moved.map((m) => `${m.from} → ${m.to}`).join(', ')}` : '');
	for (const k of todo) {
		try {
			if (existsSync(k.dir)) rmdirSync(k.dir); // empty, checked above
			mkdirSync(dirname(k.dir), { recursive: true });
			renameSync(k.old, k.dir);
		} catch (err) {
			return { ok: false, why: `could not move ${k.old} to ${k.dir} (${err instanceof Error ? err.message : String(err)})${done()}. Check both folders before starting again.` };
		}
		let linked = true;
		try {
			link(k.dir, k.old);
		} catch {
			linked = false;
			// Something made the old path again between the two steps (a 0.4.0 statusline script writing its
			// spool, say): the files are now split. Stop rather than run beside it.
			if (lstatOrNull(k.old)) {
				return { ok: false, why: `moved ${k.old} to ${k.dir}, but ${k.old} was made again before the link to the new one could take its place${done()}. Move what is in ${k.old} into ${k.dir}, remove it, then start again.` };
			}
		}
		moved.push({ from: k.old, to: k.dir, linked });
	}
	serving = true;
	return { ok: true, moved };
}

function lstatOrNull(p: string) {
	try {
		return lstatSync(p);
	} catch {
		return null;
	}
}

function realOrNull(p: string): string | null {
	try {
		return realpathSync(p);
	} catch {
		return null;
	}
}

/** The endpoint a 0.4.0 host wrote, found as 0.4.0 found its runtime folder (its environment included). */
export function oldEndpoint(e: NodeJS.ProcessEnv, home: string, onMac: boolean): string | null {
	const b = bases(e, home, onMac);
	const oldState = env('STATE_DIR', e) ?? (onMac ? join(b.config, OLD_APP_DIR, 'state') : join(b.state, OLD_APP_DIR));
	const run = env('RUNTIME_DIR', e) ?? (!onMac && b.runtime ? join(b.runtime, OLD_APP_DIR) : join(oldState, 'run'));
	try {
		return readFileSync(join(run, 'local.endpoint'), 'utf8').trim() || null;
	} catch {
		return null;
	}
}

/** Whether something accepts a connection at the endpoint's host and port (its token is not needed for that). */
export function oldHostAlive(endpoint: string): Promise<boolean> {
	let host: string;
	let port: number;
	try {
		const u = new URL(endpoint);
		host = u.hostname;
		port = Number(u.port);
	} catch {
		return Promise.resolve(false);
	}
	if (!port) return Promise.resolve(false);
	return new Promise((resolve) => {
		const s = createConnection({ host, port });
		const done = (v: boolean) => {
			s.destroy();
			resolve(v);
		};
		s.setTimeout(1000, () => done(false));
		s.once('connect', () => done(true));
		s.once('error', () => done(false));
	});
}

/** The host's Tailscale IPv4 address, or null when Tailscale is not running. */
export function tailscaleIp(): string | null {
	const bins = mac ? ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'] : ['tailscale'];
	for (const bin of bins) {
		try {
			const out = execFileSync(bin, ['ip', '-4'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
			const ip = out.split('\n')[0];
			if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
		} catch {
			// try next
		}
	}
	return null;
}

export function hostName(): string {
	try {
		return execFileSync('hostname', [], { encoding: 'utf8' }).trim().split('.')[0] || 'host';
	} catch {
		return 'host';
	}
}

/** The listen hosts, with `tailscale` resolved to this machine's tailnet address (left out when it has none). */
export function resolveHosts(hosts: string[]): string[] {
	const out: string[] = [];
	for (const h of hosts) {
		if (h === 'tailscale') {
			const ip = tailscaleIp();
			if (ip) out.push(ip);
		} else out.push(h);
	}
	return [...new Set(out)];
}
