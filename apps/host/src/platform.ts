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

/** Where each folder lives under a name: the config and state folders, and what holds them on this OS. */
interface Bases {
	config: string;
	state: string;
	cache: string;
	runtime: string | null;
}

function bases(e: NodeJS.ProcessEnv = process.env, home = homedir(), onMac = mac): Bases {
	if (onMac) return { config: join(home, 'Library', 'Application Support'), state: join(home, 'Library', 'Application Support'), cache: join(home, 'Library', 'Caches'), runtime: null };
	return {
		config: e.XDG_CONFIG_HOME ?? join(home, '.config'),
		state: e.XDG_STATE_HOME ?? join(home, '.local', 'state'),
		cache: e.XDG_CACHE_HOME ?? join(home, '.cache'),
		runtime: e.XDG_RUNTIME_DIR ?? null,
	};
}

/**
 * The folders that hold what must survive (pairings, devices, CoS state, settings), new name and old.
 * On a Mac the state folder sits inside the config folder, so the config folder alone carries both.
 */
export function keptDirs(e: NodeJS.ProcessEnv = process.env, home = homedir(), onMac = mac): { what: string; dir: string; old: string }[] {
	const b = bases(e, home, onMac);
	const out: { what: string; dir: string; old: string }[] = [];
	if (!env('CONFIG_DIR', e)) out.push({ what: 'config', dir: join(b.config, APP_DIR), old: join(b.config, OLD_APP_DIR) });
	if (!onMac && !env('STATE_DIR', e)) out.push({ what: 'state', dir: join(b.state, APP_DIR), old: join(b.state, OLD_APP_DIR) });
	return out;
}

/**
 * The new folder, or the old one while only that exists. Commands other than `serve` read through this and
 * never move anything, so a `gjetr status` beside a running 0.4.0 host leaves its folders where they are.
 */
function either(base: string): string {
	const dir = join(base, APP_DIR);
	if (serving || existsSync(dir)) return dir;
	const old = join(base, OLD_APP_DIR);
	return existsSync(old) ? old : dir;
}

export function configDir(): string {
	return env('CONFIG_DIR') ?? either(bases().config);
}

export function stateDir(): string {
	if (env('STATE_DIR')) return env('STATE_DIR')!;
	if (mac) return join(configDir(), 'state');
	return either(bases().state);
}

/** Where a standalone executable unpacks its files (assets.ts); safe to delete. Never taken over: a fresh one is unpacked. */
export function cacheDir(): string {
	return env('CACHE_DIR') ?? join(bases().cache, APP_DIR);
}

export function runtimeDir(): string {
	if (env('RUNTIME_DIR')) return env('RUNTIME_DIR')!;
	const rt = bases().runtime;
	if (!mac && rt) return either(rt);
	return join(stateDir(), 'run');
}

/** Set once `serve` has taken the old folders over: from then on only the new names are used. */
let serving = false;

export type TakeOver = { ok: true; moved: string[] } | { ok: false; why: string };

/**
 * Before `serve`: moves each old-named folder (config, state) to its new name and leaves a link at the old
 * path, so a rolled-back 0.4.0 host and anything else that still names the old path find the same files.
 * Refuses, and moves nothing, when anything is unclear: both folders hold files, the old path is a link
 * somewhere else, or the old host still answers on its endpoint. Nothing is ever deleted except an empty
 * new folder.
 */
export async function takeOverOldDirs(e: NodeJS.ProcessEnv = process.env, home = homedir(), onMac = mac, alive = oldHostAlive): Promise<TakeOver> {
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
	if (at && (await alive(at))) {
		return { ok: false, why: `the host from before the rename still answers at ${at}. Stop it first (systemctl --user stop gjetr-live), then start again.` };
	}
	const moved: string[] = [];
	for (const k of todo) {
		try {
			if (existsSync(k.dir)) rmdirSync(k.dir); // empty, checked above
			mkdirSync(dirname(k.dir), { recursive: true });
			renameSync(k.old, k.dir);
		} catch (err) {
			return { ok: false, why: `could not move ${k.old} to ${k.dir} (${err instanceof Error ? err.message : String(err)})${moved.length ? `; already moved: ${moved.join(', ')}` : ''}. Check both folders before starting again.` };
		}
		try {
			symlinkSync(k.dir, k.old);
		} catch {
			// The files are in place under the new name; only the link for a rollback is missing.
		}
		moved.push(`${k.old} → ${k.dir}`);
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

/** The endpoint a 0.4.0 host wrote in its runtime folder, if any. */
function oldEndpoint(e: NodeJS.ProcessEnv, home: string, onMac: boolean): string | null {
	const b = bases(e, home, onMac);
	const run = !onMac && b.runtime ? join(b.runtime, OLD_APP_DIR) : join(onMac ? join(b.config, OLD_APP_DIR, 'state') : join(b.state, OLD_APP_DIR), 'run');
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
