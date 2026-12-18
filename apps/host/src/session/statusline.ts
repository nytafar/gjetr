// The statusline forwarder (design 10, 1.6), beside the session hook and edited the same way: the
// settings file is changed only when it reads cleanly and has not changed since it was read; anything
// else is refused with the reason, never repaired. `install` moves the user's own `statusLine` into a
// sidecar next to our script (the object for `remove`, its command as a file the script runs after
// itself) and points `statusLine` at the script; `remove` puts the object back. The script writes what
// Claude Code sends into the host's spool, where claudeSource's `statusline` offer reads it.
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { assetPath } from '../assets.ts';
import { shellQuote } from './hook.ts';

export const STATUSLINE_VERSION = 1;
/**
 * Our files, in `<config dir>/gjetr-live/`. The script's name marks a `statusLine` as ours. These names (and the
 * GJETR_LIVE_STATUSLINE_VERSION line in the script) keep the name from before the rename: they sit in the
 * user's Claude config, and renaming them would make an install from before look like someone else's.
 */
export const STATUSLINE_DIR = 'gjetr-live';
export const STATUSLINE_FILE = 'gjetr-live-statusline.sh';
/** The user's `statusLine` object as it was, for `remove`. */
export const CHAIN_JSON = 'statusline-chain.json';
/** Its command, as a file the script runs with `sh`. Empty when there was none. */
export const CHAIN_SH = 'statusline-chain.sh';

const TEMPLATE = readFileSync(assetPath('apps/host/src/session/claude-statusline.sh'), 'utf8');

export interface StatuslineState {
	state: 'installed' | 'outdated' | 'missing' | 'refused' | 'unavailable';
	/** The user's own statusline command that ours runs after itself, when there was one. */
	chains?: string;
	settingsPath?: string;
	scriptPath?: string;
	why?: string;
}

/** Port. Adapters: the local filesystem (`localSettingsIo`), and a fake in tests. */
export interface SettingsIo {
	/** The user's home, the Claude config dir whose settings are edited, and the host's statusline spool. */
	dirs(): Promise<{ home: string; configDir: string; spoolDir: string }>;
	/** The file's text, or null when it does not exist. */
	read(path: string): Promise<string | null>;
	write(path: string, text: string, mode?: number): Promise<void>;
	/** Deletes the file; nothing when it does not exist. */
	remove(path: string): Promise<void>;
}

/** The script for this spool and chain file. */
export function statuslineScript(spoolDir: string, chainPath: string): string {
	return TEMPLATE.replace('@SPOOL@', () => shellQuote(spoolDir)).replace('@CHAIN@', () => shellQuote(chainPath));
}

export function statuslineEntry(scriptPath: string, padding?: number): Record<string, unknown> {
	return { type: 'command', command: `sh ${shellQuote(scriptPath)}`, ...(padding != null ? { padding } : {}) };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ours = (v: unknown) => isObj(v) && typeof v.command === 'string' && v.command.includes(STATUSLINE_FILE);

type Parsed = { ok: true; root: Record<string, unknown> } | { ok: false; reason: string };

function parseSettings(text: string | null): Parsed {
	if (text === null || !text.trim()) return { ok: true, root: {} };
	let root: unknown;
	try {
		root = JSON.parse(text);
	} catch (e) {
		return { ok: false, reason: `settings.json is not valid JSON (${e instanceof Error ? e.message : String(e)})` };
	}
	// Numbers JavaScript cannot hold exactly would change on rewrite: refuse.
	if (/(?<!["\w.])-?\d{16,}/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) return { ok: false, reason: 'settings.json has numbers that cannot be written back unchanged' };
	if (!isObj(root)) return { ok: false, reason: 'settings.json is not an object' };
	if (root.statusLine !== undefined && !isObj(root.statusLine)) return { ok: false, reason: '"statusLine" is not an object' };
	return { ok: true, root };
}

function render(root: Record<string, unknown>, like: string | null): string {
	const indent = (like && /\n([ \t]+)\S/.exec(like)?.[1]) || '  ';
	return `${JSON.stringify(root, null, indent)}\n`;
}

/** The settings with `statusLine` pointing at our script, keeping the user's padding. */
export function withStatusline(root: Record<string, unknown>, scriptPath: string, like: string | null): string {
	const prev = root.statusLine;
	const padding = isObj(prev) && typeof prev.padding === 'number' ? prev.padding : undefined;
	return render({ ...root, statusLine: statuslineEntry(scriptPath, padding) }, like);
}

/** The settings with the user's own `statusLine` back, or none when there was none. */
export function withoutStatusline(root: Record<string, unknown>, prev: Record<string, unknown> | null, like: string | null): string {
	const { statusLine: _ours, ...rest } = root;
	return render(prev ? { ...rest, statusLine: prev } : rest, like);
}

export function statuslineStatus(settings: string | null, script: string | null, scriptPath: string, expected: string): StatuslineState['state'] {
	const p = parseSettings(settings);
	if (!p.ok) return 'refused';
	const entry = p.root.statusLine;
	if (!ours(entry)) return 'missing';
	const version = script ? Number(/^# GJETR_LIVE_STATUSLINE_VERSION=(\d+)$/m.exec(script)?.[1] ?? NaN) : NaN;
	if (!script || !(version >= STATUSLINE_VERSION)) return 'outdated';
	if ((entry as Record<string, unknown>).type !== 'command' || (entry as Record<string, unknown>).command !== statuslineEntry(scriptPath).command) return 'outdated';
	if (version === STATUSLINE_VERSION && script !== expected) return 'outdated';
	return 'installed';
}

export function claudeStatusline(io: SettingsIo) {
	return async (action: 'check' | 'install' | 'remove'): Promise<StatuslineState> => {
		let dirs: { home: string; configDir: string; spoolDir: string };
		try {
			dirs = await io.dirs();
		} catch (e) {
			return { state: 'unavailable', why: e instanceof Error ? e.message : String(e) };
		}
		const settingsPath = join(dirs.configDir, 'settings.json');
		const dir = join(dirs.configDir, STATUSLINE_DIR);
		const scriptPath = join(dir, STATUSLINE_FILE);
		const chainJson = join(dir, CHAIN_JSON);
		const chainSh = join(dir, CHAIN_SH);
		const expected = statuslineScript(dirs.spoolDir, chainSh);
		const paths = { settingsPath, scriptPath };
		try {
			const settings = await io.read(settingsPath);
			const parsed = parseSettings(settings);
			if (!parsed.ok) return { state: 'refused', why: parsed.reason, ...paths };
			const state = statuslineStatus(settings, await io.read(scriptPath), scriptPath, expected);
			const chained = async () => {
				const c = (await io.read(chainSh))?.trim();
				return c ? { chains: c } : {};
			};
			const unchanged = async () => (await io.read(settingsPath)) === settings;
			const changedWhy = 'settings.json changed while it was read. Try again.';

			if (action === 'check') return { state, ...(state === 'missing' ? {} : await chained()), ...paths };

			if (action === 'remove') {
				// Not ours (never installed, or replaced since): the settings are the user's; our files stay, so
				// nothing of theirs is lost.
				if (state === 'missing') return { state, ...paths };
				const prevText = await io.read(chainJson);
				let prev: Record<string, unknown> | null = null;
				if (prevText !== null && prevText.trim()) {
					let v: unknown;
					try {
						v = JSON.parse(prevText);
					} catch {
						return { state: 'refused', why: `${CHAIN_JSON} is not valid JSON, so the old statusline cannot be put back`, ...paths };
					}
					if (v !== null && !isObj(v)) return { state: 'refused', why: `${CHAIN_JSON} holds no statusline object`, ...paths };
					prev = v as Record<string, unknown> | null;
				}
				const text = withoutStatusline(parsed.root, prev, settings);
				if (!(await unchanged())) return { state: 'refused', why: changedWhy, ...paths };
				await io.write(settingsPath, text);
				await io.remove(scriptPath);
				await io.remove(chainSh);
				await io.remove(chainJson);
				return { state: statuslineStatus(await io.read(settingsPath), await io.read(scriptPath), scriptPath, expected), ...paths };
			}

			if (state === 'installed') return { state, ...(await chained()), ...paths };
			// Ours but outdated: the sidecar already holds the user's statusline. Moving our own entry into it
			// would make the script run itself.
			if (state === 'missing') {
				const prev = parsed.root.statusLine as Record<string, unknown> | undefined;
				const command = prev && typeof prev.command === 'string' ? prev.command : '';
				if (!(await unchanged())) return { state: 'refused', why: changedWhy, ...paths };
				await io.write(chainJson, `${JSON.stringify(prev ?? null, null, 2)}\n`, 0o600);
				await io.write(chainSh, command ? `${command}\n` : '', 0o600);
			} else if (!(await unchanged())) return { state: 'refused', why: changedWhy, ...paths };
			await io.write(scriptPath, expected, 0o644);
			const entry = parsed.root.statusLine;
			if (!(ours(entry) && (entry as Record<string, unknown>).type === 'command' && (entry as Record<string, unknown>).command === statuslineEntry(scriptPath).command)) {
				await io.write(settingsPath, withStatusline(parsed.root, scriptPath, settings));
			}
			return { state: statuslineStatus(await io.read(settingsPath), await io.read(scriptPath), scriptPath, expected), ...(await chained()), ...paths };
		} catch (e) {
			return { state: 'unavailable', why: e instanceof Error ? e.message : String(e), ...paths };
		}
	};
}

// ---------- the local filesystem ----------

/** The Claude config dir a plain `claude` of this environment uses. */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
	const home = env.HOME || homedir();
	const dir = env.CLAUDE_CONFIG_DIR?.trim();
	if (!dir) return join(home, '.claude');
	if (dir === '~' || dir.startsWith('~/')) return resolve(home + dir.slice(1));
	return resolve(dir);
}

let seq = 0;

/**
 * SettingsIo on this machine. A write goes to a temp file renamed into place, in the directory of the
 * file's real path: a cswap session profile's settings.json is a link to ~/.claude's, and a rename onto
 * the link would replace it.
 */
export function localSettingsIo(spoolDir: string, env: NodeJS.ProcessEnv = process.env): SettingsIo {
	return {
		async dirs() {
			// A cswap session profile links settings.json to ~/.claude's: the one statusLine entry is shared,
			// so our script and sidecar live beside the real file, the same from every profile.
			const dir = claudeConfigDir(env);
			const real = await realpath(join(dir, 'settings.json')).catch(() => null);
			return { home: env.HOME || homedir(), configDir: real ? dirname(real) : dir, spoolDir };
		},
		async read(path) {
			try {
				return await readFile(path, 'utf8');
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
				throw e;
			}
		},
		async write(path, text, mode) {
			const real = await realpath(path).catch(() => path);
			// An existing file keeps its mode unless the caller names one.
			const keep = await stat(real).then((s) => s.mode & 0o777, () => 0o644);
			await mkdir(dirname(real), { recursive: true });
			const tmp = `${real}.${process.pid}.${++seq}.tmp`;
			await writeFile(tmp, text, { mode: mode ?? keep });
			await chmod(tmp, mode ?? keep);
			await rename(tmp, real);
		},
		async remove(path) {
			await rm(path, { force: true });
		},
	};
}

// ---------- `gjetr statusline check|install|remove` ----------

/** The CLI: acts on this machine's Claude config dir (CLAUDE_CONFIG_DIR, else ~/.claude). Exit 1 when refused or unavailable. */
export async function runStatuslineCommand(args: string[], deps: { io: SettingsIo; print?: (line: string) => void }): Promise<number> {
	const print = deps.print ?? ((l: string) => console.log(l));
	const json = args.includes('--json');
	const action = args.find((a) => !a.startsWith('-'));
	if (action !== 'check' && action !== 'install' && action !== 'remove') {
		print('usage: gjetr statusline check|install|remove [--json]');
		return 2;
	}
	const r = await claudeStatusline(deps.io)(action);
	if (json) print(JSON.stringify(r, null, 2));
	else {
		print(`statusline: ${r.state}`);
		if (r.settingsPath) print(`settings:   ${r.settingsPath}`);
		if (r.chains) print(`chains:     ${r.chains}`);
		if (r.why) print(`why:        ${r.why}`);
	}
	return r.state === 'refused' || r.state === 'unavailable' ? 1 : 0;
}
