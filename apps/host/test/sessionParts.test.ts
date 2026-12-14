// The session modules' edges: the Claude hook installer (the plugin's exact script and entry), a
// transcript that is replaced under the same path, and CoS's hc guard under «Krev trykk».
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeClock } from '@gjetr-live/protocol';
import { claudeHook, HOOK_SCRIPT, hookEntry, hookStatus, withHook } from '../src/session/hook.ts';
import { cosHcWrapper, fileSettings } from '../src/session/settings.ts';
import { TranscriptConversation } from '../src/session/transcript.ts';
import { ManagedCodex } from '../src/session/managed.ts';

describe('ManagedCodex.terminate', () => {
	it('kills the TUI and the server, then removes both', async () => {
		const calls: string[] = [];
		const request = async <T>(method: string, p?: Record<string, unknown>): Promise<T> => {
			calls.push(`${method} ${String(p?.terminal)}`);
			return {} as T;
		};
		const m = new ManagedCodex({ request, connect: async () => { throw new Error('no'); }, newId: () => 'x', now: () => 0 });
		await m.terminate({ bindingId: 'b', gen: 1, sock: '/s', bin: '/c', version: '', scope: '', thread: 'th', server: 't1', tui: 't2', name: null, cwd: '/w', local: true });
		expect(calls).toEqual(['terminal.kill t2', 'terminal.kill t1', 'terminal.rm t2', 'terminal.rm t1']);
	});
});

const micro = async (n = 30) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

describe('Claude session hook', () => {
	const script = '/home/user/.claude/hooks/obsidian-herdr-session.sh';
	it('is the plugin script, versioned, and its one SessionStart entry', () => {
		expect(HOOK_SCRIPT).toMatch(/^#!\/bin\/sh\n/);
		expect(HOOK_SCRIPT).toContain('# OBSIDIAN_HERDR_HOOK_VERSION=1');
		expect(hookEntry(script)).toEqual({ matcher: '^(startup|resume|clear|compact|fork)$', hooks: [{ type: 'command', command: `sh ${script}`, timeout: 10 }] });
		expect(hookEntry('/a b/x.sh').hooks[0]!.command).toBe("sh '/a b/x.sh'");
	});

	it('adds the entry beside other hooks, keeps the indent, and refuses what it cannot rewrite safely', () => {
		const other = { matcher: 'startup', hooks: [{ type: 'command', command: 'echo hi' }] };
		const r = withHook(`{\n\t"model": "x",\n\t"hooks": { "SessionStart": [${JSON.stringify(other)}] }\n}\n`, script);
		expect(r.ok && r.changed).toBe(true);
		if (!r.ok) return;
		expect(r.text).toContain('\n\t"model"');
		expect(JSON.parse(r.text).hooks.SessionStart).toEqual([other, hookEntry(script)]);
		expect(withHook(r.text, script)).toMatchObject({ ok: true, changed: false });
		expect(withHook('{ not json', script)).toMatchObject({ ok: false });
		expect(withHook('{"hooks": []}', script)).toMatchObject({ ok: false });
		expect(withHook('{"n": 12345678901234567890}', script)).toMatchObject({ ok: false });
		expect(withHook(null, script)).toMatchObject({ ok: true, changed: true });
	});

	it('reads installed, outdated and missing as the plugin does', () => {
		const settings = JSON.stringify({ hooks: { SessionStart: [hookEntry(script)] } });
		expect(hookStatus(settings, HOOK_SCRIPT, script)).toBe('installed');
		expect(hookStatus(settings, HOOK_SCRIPT.replace('exit 0\n', 'exit 0 \n'), script)).toBe('outdated');
		expect(hookStatus(settings, null, script)).toBe('outdated');
		expect(hookStatus('{}', HOOK_SCRIPT, script)).toBe('missing');
	});

	it('installs through hc: script and settings written, then read back as installed', async () => {
		const files = new Map<string, string>([['/home/user/.claude/settings.json', '{\n  "theme": "dark"\n}\n']]);
		const request = async <T>(method: string, p?: Record<string, unknown>): Promise<T> => {
			if (method === 'machine.exec') return { code: 0, stdout: Buffer.from('/home/user\n\n').toString('base64') } as T;
			if (method === 'file.read') {
				const text = files.get(String(p?.path));
				if (text === undefined) throw Object.assign(new Error('no such file'), { kind: 'not_found' });
				return { text } as T;
			}
			if (method === 'file.write') {
				files.set(String(p?.path), Buffer.from(String(p?.data), 'base64').toString('utf8'));
				return {} as T;
			}
			throw new Error(method);
		};
		const hook = claudeHook(request, 'box');
		expect(await hook(null, 'check')).toMatchObject({ machine: 'box', state: 'missing' });
		expect(await hook(null, 'install')).toMatchObject({ machine: 'box', state: 'installed', scriptPath: script });
		expect(files.get(script)).toBe(HOOK_SCRIPT);
		expect(JSON.parse(files.get('/home/user/.claude/settings.json')!)).toEqual({ theme: 'dark', hooks: { SessionStart: [hookEntry(script)] } });
	});
});

describe('TranscriptConversation', () => {
	const line = (uuid: string, parent: string | null, text: string) => JSON.stringify({ type: 'user', uuid, parentUuid: parent, origin: { kind: 'human' }, message: { role: 'user', content: text } });
	it('reads complete lines only, and starts over when the file is replaced', async () => {
		const clock = fakeClock(0);
		let text = `${line('u1', null, 'one')}\n${line('u2', 'u1', 'two').slice(0, 20)}`;
		const changes: string[] = [];
		const request = async <T>(_m: string, p: Record<string, unknown>): Promise<T> => {
			const all = text.split(/(?<=\n)/);
			const from = Number(p.offset);
			const got = all.slice(from - 1, from - 1 + Number(p.limit));
			return { text: got.join(''), first: from, last: from + got.length - 1, lines: all.length } as T;
		};
		const c = new TranscriptConversation({ request: request as never, path: '/t.jsonl', machine: null, clock, changed: (x) => changes.push(x.type), working: () => false });
		await micro();
		expect(c.state.turns.map((t) => t.prompt?.text)).toEqual(['one']);
		text = `${line('u1', null, 'one')}\n${line('u2', 'u1', 'two')}\n`;
		c.read();
		await micro();
		expect(c.state.turns.map((t) => t.prompt?.text)).toEqual(['one', 'two']);
		// Another file under the same path (fewer lines): the state starts over.
		text = `${line('x1', null, 'fresh')}\n`;
		c.read();
		await micro(60);
		expect(c.state.turns.map((t) => t.prompt?.text)).toEqual(['fresh']);
		expect(changes.filter((x) => x === 'replaced')).toHaveLength(2);
		c.close();
	});

	// hc's file.read refuses an offset past the end ("offset N: the file has N-1 lines"), so a read with
	// nothing new must not ask for the line after the last one.
	it('reads a file that has not grown without a problem, and still sees a replaced one', async () => {
		const clock = fakeClock(0);
		let text = `${line('u1', null, 'one')}\n${line('u2', 'u1', 'two')}\n`;
		const asked: number[] = [];
		const request = async <T>(_m: string, p: Record<string, unknown>): Promise<T> => {
			const all = text.split(/(?<=\n)/);
			const from = Number(p.offset);
			asked.push(from);
			if (from === 0 || (from > all.length && from > 1)) throw Object.assign(new Error(`offset ${from}: the file has ${all.length} lines`), { kind: 'invalid_params' });
			const got = all.slice(from - 1, from - 1 + Number(p.limit));
			return { text: got.join(''), first: from, last: from + got.length - 1, lines: all.length } as T;
		};
		const changes: string[] = [];
		const c = new TranscriptConversation({ request: request as never, path: '/t.jsonl', machine: null, clock, changed: (x) => changes.push(x.type), working: () => false });
		await micro();
		c.read();
		await micro();
		expect(c.problem).toBeNull();
		expect(asked.every((n) => n <= 2)).toBe(true);
		text += `${line('u3', 'u2', 'three')}\n`;
		c.read();
		await micro();
		expect(c.problem).toBeNull();
		expect(c.state.turns.map((t) => t.prompt?.text)).toEqual(['one', 'two', 'three']);
		// Same length, other lines: another file.
		text = `${line('x1', null, 'a')}\n${line('x2', 'x1', 'b')}\n${line('x3', 'x2', 'c')}\n`;
		c.read();
		await micro(60);
		expect(c.state.turns.map((t) => t.prompt?.text)).toEqual(['a', 'b', 'c']);
		expect(c.problem).toBeNull();
		c.close();
	});
});

describe('host settings file', () => {
	it('is off without a file, written whole, and kept', () => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-settings-'));
		const s = fileSettings(dir);
		expect(s.get()).toEqual({ requireTap: false, parkAfterSec: 15 });
		s.set({ requireTap: true });
		expect(readFileSync(s.path, 'utf8')).toBe('{"requireTap":true,"parkAfterSec":15}\n');
		expect(readdirSync(dir)).toEqual(['host-settings.json']);
		expect(fileSettings(dir).get()).toEqual({ requireTap: true, parkAfterSec: 15 });
		s.set({ requireTap: false });
		expect(fileSettings(dir).get()).toEqual({ requireTap: false, parkAfterSec: 15 });
	});

	it('keeps «Parker samtalen etter» beside «Krev trykk», each set alone (design 06)', () => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-settings-'));
		const s = fileSettings(dir);
		s.set({ requireTap: true });
		s.set({ parkAfterSec: 0 });
		expect(fileSettings(dir).get()).toEqual({ requireTap: true, parkAfterSec: 0 });
		s.set({ parkAfterSec: 60 });
		expect(fileSettings(dir).get()).toEqual({ requireTap: true, parkAfterSec: 60 });
		// A file from before design 06, or a value out of range: the default.
		writeFileSync(s.path, '{"requireTap":false}');
		expect(fileSettings(dir).get()).toEqual({ requireTap: false, parkAfterSec: 15 });
		writeFileSync(s.path, '{"requireTap":false,"parkAfterSec":9999}');
		expect(fileSettings(dir).get().parkAfterSec).toBe(15);
	});

	it('fails closed on a file it cannot read, and says so', () => {
		for (const text of ['{"requireTap":', '', 'null', '{"requireTap":"no"}']) {
			const dir = mkdtempSync(join(tmpdir(), 'gjetr-settings-'));
			writeFileSync(join(dir, 'host-settings.json'), text);
			const logs: string[] = [];
			expect(fileSettings(dir, (_l, m) => logs.push(m)).get()).toMatchObject({ requireTap: true });
			expect(logs).toHaveLength(1);
			expect(logs[0]).toContain('counts as on');
		}
	});
});

describe("CoS's hc guard", () => {
	it('refuses keys and send to a blocked terminal only while «Krev trykk» is on', () => {
		const dir = mkdtempSync(join(tmpdir(), 'gjetr-cos-hc-'));
		const fake = join(dir, 'real-hc');
		// hc get --json <t>: tb is blocked, tz does not exist, the rest are idle. Anything else prints what ran.
		writeFileSync(fake, '#!/bin/sh\nif [ "$1" = get ]; then case $3 in tb) echo \'{"address":"tb","state":"live","status":{"app":"codex","state":"blocked"}}\';; tz) echo \'{"error":{"kind":"not_found"}}\'; exit 3;; *) echo "{\\"address\\":\\"$3\\",\\"state\\":\\"live\\",\\"status\\":{\\"app\\":\\"codex\\",\\"state\\":\\"idle\\"}}";; esac; exit 0; fi\necho "ran $*"\n', { mode: 0o755 });
		// The host's view (gjetr-live pending <addr> --json): tc has a card though hc says idle; th fails.
		const cli = join(dir, 'gjetr-live');
		writeFileSync(cli, '#!/bin/sh\ncase $2 in tc) echo \'[{"addr":"tc","request":{"id":"b:1:0"}}]\';; th) exit 1;; *) echo \'[]\';; esac\n', { mode: 0o755 });
		const settings = fileSettings(dir);
		const hc = cosHcWrapper(join(dir, 'bin'), fake, settings.path, [cli]);
		const run = (...args: string[]) => {
			try {
				return { code: 0, out: execFileSync(hc, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() };
			} catch (e) {
				return { code: (e as { status: number }).status, out: String((e as { stderr: string }).stderr).trim() };
			}
		};
		expect(run('keys', 'tb', 'enter')).toEqual({ code: 0, out: 'ran keys tb enter' });
		settings.set({ requireTap: true });
		expect(run('keys', 'tb', 'enter').code).toBe(3);
		expect(run('send', '--force', 'tb', 'yes').code).toBe(3);
		expect(run('send', 'ti', 'hello')).toEqual({ code: 0, out: 'ran send ti hello' });
		expect(run('read', 'tb')).toEqual({ code: 0, out: 'ran read tb' });
		// Global flags before the subcommand, options with values, and `--`.
		expect(run('--json', 'keys', 'tb', 'enter').code).toBe(3);
		expect(run('send', '--if', 'idle', 'tb', 'yes').code).toBe(3);
		expect(run('send', '--timeout=5', '--wait', 'tb', 'yes').code).toBe(3);
		expect(run('send', '--if', 'tb', 'ti', 'x')).toEqual({ code: 0, out: 'ran send --if tb ti x' });
		expect(run('keys', '--', 'tb', 'y').code).toBe(3);
		expect(run('interrupt', '--timeout', '3', 'tb').code).toBe(3);
		// The host's card counts though hc says idle; a check that fails is a no.
		expect(run('keys', 'tc', 'y').code).toBe(3);
		expect(run('keys', 'th', 'y').code).toBe(3);
		expect(run('keys', 'tz', 'y').code).toBe(3);
		expect(run('keys').code).toBe(3);
		// The ways around it are closed while the setting is on.
		for (const sub of ['connect', 'exec', 'run', 'attach']) expect(run('--json', sub, 'ls').code).toBe(3);
		expect(fileSettings(dir).get()).toMatchObject({ requireTap: true });
		// A file it cannot read is on for the guard too.
		writeFileSync(settings.path, '{"requireTap":');
		expect(run('keys', 'tb', 'enter').code).toBe(3);
		// Off again: everything passes, connect, exec and run too.
		settings.set({ requireTap: false });
		expect(run('exec', 'ls')).toEqual({ code: 0, out: 'ran exec ls' });
		expect(run('keys', 'tb', 'enter')).toEqual({ code: 0, out: 'ran keys tb enter' });
	});
});
