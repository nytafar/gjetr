// The Claude session hook (ADR-0006), installed by the host on a machine through hc, with the
// consent the phone asked for (design 05 §11.3). The script and the settings entry are exactly
// the ones Gjetr Obsidian writes (claude-session-hook.sh is its POSIX script, byte for byte, MIT,
// same author), so either client sees the other's install as current. The settings file is
// edited only when it reads cleanly; anything else is refused with the reason, never repaired.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assetPath } from '../assets.ts';

export const HOOK_FILE = 'obsidian-herdr-session.sh';
export const HOOK_VERSION = 1;
export const HOOK_MATCHER = '^(startup|resume|clear|compact|fork)$';
export const HOOK_SCRIPT = readFileSync(assetPath('apps/host/src/session/claude-session-hook.sh'), 'utf8');

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
export type HookState = { machine: string; state: 'installed' | 'outdated' | 'missing' | 'refused' | 'unavailable'; settingsPath?: string; scriptPath?: string; why?: string };

export function shellQuote(word: string): string {
	if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
	return `'${word.replace(/'/g, `'\\''`)}'`;
}

export function hookEntry(scriptPath: string) {
	return { matcher: HOOK_MATCHER, hooks: [{ type: 'command', command: `sh ${shellQuote(scriptPath)}`, timeout: 10 }] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ours = (g: unknown) => isObj(g) && Array.isArray(g.hooks) && g.hooks.some((h) => isObj(h) && h.type === 'command' && typeof h.command === 'string' && h.command.includes(HOOK_FILE));

/** The settings with our one entry, or why they cannot be changed safely. */
export function withHook(text: string | null, scriptPath: string): { ok: true; text: string; changed: boolean } | { ok: false; reason: string } {
	let root: unknown = {};
	if (text !== null && text.trim()) {
		try {
			root = JSON.parse(text);
		} catch (e) {
			return { ok: false, reason: `settings.json is not valid JSON (${e instanceof Error ? e.message : String(e)})` };
		}
		// Numbers JavaScript cannot hold exactly would change on rewrite: refuse.
		if (/(?<!["\w.])-?\d{16,}/.test(text.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) return { ok: false, reason: 'settings.json has numbers that cannot be written back unchanged' };
	}
	if (!isObj(root)) return { ok: false, reason: 'settings.json is not an object' };
	const hooks = root.hooks ?? {};
	if (!isObj(hooks)) return { ok: false, reason: '"hooks" is not an object' };
	const start = hooks.SessionStart ?? [];
	if (!Array.isArray(start)) return { ok: false, reason: '"hooks.SessionStart" is not a list' };
	const entry = hookEntry(scriptPath);
	const mine = start.filter(ours);
	if (mine.length === 1 && JSON.stringify(mine[0]) === JSON.stringify(entry)) return { ok: true, text: text ?? '', changed: false };
	const next = { ...root, hooks: { ...hooks, SessionStart: [...start.filter((g) => !ours(g)), entry] } };
	const indent = (text && /\n([ \t]+)\S/.exec(text)?.[1]) || '  ';
	return { ok: true, text: `${JSON.stringify(next, null, indent)}\n`, changed: true };
}

export function hookStatus(settings: string | null, script: string | null, scriptPath: string): HookState['state'] {
	let root: unknown = {};
	try {
		root = settings?.trim() ? JSON.parse(settings) : {};
	} catch {
		return 'refused';
	}
	const start = isObj(root) && isObj(root.hooks) && Array.isArray(root.hooks.SessionStart) ? root.hooks.SessionStart : [];
	const mine = start.filter(ours);
	if (!mine.length) return 'missing';
	const version = script ? Number(/^# OBSIDIAN_HERDR_HOOK_VERSION=(\d+)$/m.exec(script)?.[1] ?? NaN) : NaN;
	if (!script || !(version >= HOOK_VERSION)) return 'outdated';
	if (mine.length !== 1 || JSON.stringify(mine[0]) !== JSON.stringify(hookEntry(scriptPath))) return 'outdated';
	if (version === HOOK_VERSION && script !== HOOK_SCRIPT) return 'outdated';
	return 'installed';
}

const b64 = (s: unknown) => (typeof s === 'string' ? Buffer.from(s, 'base64').toString('utf8') : '');

export function claudeHook(request: Request, hostName: string) {
	return async (machine: string | null, action: 'check' | 'install'): Promise<HookState> => {
		const on = machine && machine !== hostName ? { on: machine } : {};
		const name = machine ?? hostName;
		let home = '';
		let configEnv = '';
		try {
			const r = await request<{ stdout?: string; code?: number }>('machine.exec', { argv: ['sh', '-c', 'printf "%s\\n%s\\n" "$HOME" "${CLAUDE_CONFIG_DIR:-}"'], timeout: 15, ...on });
			[home = '', configEnv = ''] = b64(r?.stdout).split('\n');
		} catch (e) {
			return { machine: name, state: 'unavailable', why: `Cannot reach the machine: ${e instanceof Error ? e.message : String(e)}` };
		}
		const env = configEnv.trim();
		const dir = (env.startsWith('/') ? env : env === '~' || env.startsWith('~/') ? `${home}${env.slice(1)}` : `${home}/.claude`).replace(/\/+$/, '');
		if (!dir.startsWith('/')) return { machine: name, state: 'unavailable', why: 'Could not find the Claude folder there (no POSIX home folder).' };
		const settingsPath = `${dir}/settings.json`;
		const scriptPath = `${dir}/hooks/${HOOK_FILE}`;
		const read = async (path: string): Promise<string | null> => {
			try {
				const r = await request<{ text?: unknown }>('file.read', { path, ...on });
				return typeof r?.text === 'string' ? r.text : '';
			} catch (e) {
				if ((e as { kind?: string }).kind === 'not_found') return null;
				throw e;
			}
		};
		const paths = { settingsPath, scriptPath };
		try {
			const settings = await read(settingsPath);
			const script = await read(scriptPath);
			const state = hookStatus(settings, script, scriptPath);
			if (action === 'check' || state === 'installed') return { machine: name, state, ...paths };
			const edit = withHook(settings, scriptPath);
			if (!edit.ok) return { machine: name, state: 'refused', why: edit.reason, ...paths };
			// The file must not have changed between the read and the write.
			if ((await read(settingsPath)) !== settings) return { machine: name, state: 'refused', why: 'settings.json changed while it was read. Try again.', ...paths };
			await request('file.write', { path: scriptPath, data: Buffer.from(HOOK_SCRIPT, 'utf8').toString('base64'), ...on });
			if (edit.changed) await request('file.write', { path: settingsPath, data: Buffer.from(edit.text, 'utf8').toString('base64'), ...on });
			return { machine: name, state: hookStatus(await read(settingsPath), await read(scriptPath), scriptPath), ...paths };
		} catch (e) {
			return { machine: name, state: 'unavailable', why: e instanceof Error ? e.message : String(e), ...paths };
		}
	};
}
