// The fused CoS's harness folder and session (design 09, ADR-0002): `cos init` writes the template
// and trusts the folder, and the host finds, starts or resumes the CoS's one long-lived thread.
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { connectAppServer } from '@gjetr-live/codex';
import { fakeAppServer } from '@gjetr-live/codex/testing';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { renderTemplate, trustFolder, trustLine, writeHarness } from '../src/cosInit.ts';
import { cosSession, cosWorkspaceLineId, terminalName, COS_FIRST_MESSAGE, readCosState, writeCosState } from '../src/session/cosSession.ts';
import { L, type ManagedBinding, type ManagedCodex } from '../src/session/managed.ts';

const realClock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const tmp = () => mkdtempSync(join(tmpdir(), 'gjetr-cos-'));

describe('cos init', () => {
	it('writes the harness from the template, filled in, and records the folder as the CoS', () => {
		const dir = tmp();
		const folder = join(dir, 'chief');
		const stateFile = join(dir, 'cos-session.json');
		const r = writeHarness({ folder, name: 'Robin', language: 'nb', cos: { ...DEFAULT_CONFIG.cos, serviceTier: 'priority' }, stateFile });
		expect(r.written).toEqual(['.agents/skills/hc/SKILL.md', '.codex/config.toml', 'AGENTS.md', 'voice.md']);
		const voice = readFileSync(join(folder, 'voice.md'), 'utf8');
		expect(voice).toContain('You are Robin, not ChatGPT.');
		expect(voice).toContain('Speak Norwegian Bokmål');
		expect(voice).not.toContain('{{');
		const config = readFileSync(join(folder, '.codex/config.toml'), 'utf8');
		expect(config).toContain(`model = "${DEFAULT_CONFIG.cos.model}"`);
		expect(config).toContain('approval_policy = "never"');
		expect(config).toContain('sandbox_mode = "danger-full-access"');
		expect(config).toContain('service_tier = "priority"');
		expect(readCosState(stateFile)).toEqual({ cwd: folder, name: 'Robin' });
	});

	it('leaves files that are there, and keeps the thread when the folder is the same', () => {
		const dir = tmp();
		const folder = join(dir, 'chief');
		const stateFile = join(dir, 'cos-session.json');
		writeHarness({ folder, language: 'en', cos: DEFAULT_CONFIG.cos, stateFile });
		writeFileSync(join(folder, 'voice.md'), 'mine');
		writeCosState(stateFile, { cwd: folder, name: 'cos', threadId: 'th-1' });
		const r = writeHarness({ folder, language: 'en', cos: DEFAULT_CONFIG.cos, stateFile });
		expect(r.written).toEqual([]);
		expect(r.kept).toContain('voice.md');
		expect(readFileSync(join(folder, 'voice.md'), 'utf8')).toBe('mine');
		expect(readCosState(stateFile)?.threadId).toBe('th-1');
		// Another folder is another CoS: its thread starts fresh.
		writeHarness({ folder: join(dir, 'other'), language: 'en', cos: DEFAULT_CONFIG.cos, stateFile });
		expect(readCosState(stateFile)).toEqual({ cwd: join(dir, 'other'), name: 'cos' });
	});

	it('leaves out a settings line with no value, and names the default voice', () => {
		expect(renderTemplate('model = "{{model}}"\neffort = "x"\n{{service_tier}}\n', { model: '', service_tier: '' })).toBe('effort = "x"\n');
		const dir = tmp();
		writeHarness({ folder: join(dir, 'c'), language: 'en', cos: DEFAULT_CONFIG.cos, stateFile: join(dir, 's.json') });
		expect(readFileSync(join(dir, 'c', 'voice.md'), 'utf8')).toMatch(/^You are Gjetr, not ChatGPT\./);
	});

	it('trusts the folder through Codex\'s own config write', async () => {
		const fake = fakeAppServer();
		const as = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock: realClock });
		expect(await trustFolder(as, '/srv/harness/chief')).toBeNull();
		expect(fake.core.calls('config/value/write')[0]!.params).toEqual({ keyPath: 'projects', mergeStrategy: 'upsert', value: { '/srv/harness/chief': { trust_level: 'trusted' } } });
		expect(trustLine('/x/y')).toBe('[projects."/x/y"]\ntrust_level = "trusted"');
	});
});

describe('the CoS session', () => {
	function rig(o: { live?: ManagedBinding; threadId?: string; resumeFails?: boolean } = {}) {
		const dir = tmp();
		const file = join(dir, 'cos-session.json');
		writeCosState(file, { cwd: '/h/chief', name: 'cos', ...(o.threadId ? { threadId: o.threadId } : {}) });
		const calls: string[] = [];
		const fresh: ManagedBinding = { bindingId: 'new', gen: 1, sock: '/run/new.sock', bin: '/bin/codex', version: '0.178.0', scope: 'cwd:/h/chief', thread: null, server: 'srv-new', tui: null, name: 'cos', cwd: '/h/chief', local: true, cos: '/h/chief' };
		const managed = {
			async start(s: { cwd: string; cos?: string; keep?: boolean }) {
				calls.push(`start ${s.cwd} cos=${s.cos} keep=${s.keep}`);
				return { addr: fresh.server, bindingId: fresh.bindingId, binding: fresh };
			},
			async first(_b: ManagedBinding, text: string) {
				calls.push(`first ${text === COS_FIRST_MESSAGE ? 'COS_FIRST' : text}`);
				return { threadId: 'th-new', tui: 'tui-new' };
			},
			async resume(_b: ManagedBinding, threadId: string) {
				calls.push(`resume ${threadId}`);
				if (o.resumeFails) throw new Error('no rollout found');
				return { threadId, tui: 'tui-new' };
			},
			async terminate(b: ManagedBinding) {
				calls.push(`terminate ${b.bindingId}`);
			},
		} as unknown as ManagedCodex;
		let live = o.live ?? null;
		const cs = cosSession({
			file, managed, clock: realClock, connect: async () => ({ close() {} }) as never,
			bindings: () => new Map(live ? [[live.bindingId, live]] : []),
		});
		return { cs, calls, file, setLive: (next: ManagedBinding | null) => (live = next) };
	}
	const LIVE: ManagedBinding = { bindingId: 'b1', gen: 1, sock: '/run/b1.sock', bin: '/bin/codex', version: '0.178.0', scope: 'cwd:/h/chief', thread: 'th-1', server: 'srv', tui: 'tui', name: 'cos', cwd: '/h/chief', local: true, cos: '/h/chief' };

	it('uses the live CoS session and records its thread', async () => {
		const t = rig({ live: LIVE });
		expect(await t.cs.ensure()).toBe(LIVE);
		expect(t.calls).toEqual([]);
		expect(readCosState(t.file)?.threadId).toBe('th-1');
		expect(t.cs.binding()).toBe(LIVE);
	});

	it('publishes the stable CoS line on the configured fused TUI as its binding changes', () => {
		const t = rig({ live: { ...LIVE, tui: null } });
		const terminal = (address: string, role = 'tui') => ({ address, labels: { [L.role]: role, [L.cos]: '/h/chief' } });
		const lineFor = (addr: string, role?: string) => cosWorkspaceLineId(terminal(addr, role), t.cs, 'chief');
		expect(lineFor('srv', 'server')).toBeNull();
		expect(lineFor('tui')).toBeNull();
		t.setLive(LIVE);
		expect(lineFor('tui')).toBe('chief');
		expect(lineFor('other-tui')).toBeNull();
		expect(cosWorkspaceLineId(terminal('tui'), null, 'chief')).toBeNull();
		t.setLive({ ...LIVE, server: 'new-srv', tui: 'new-tui' });
		expect(lineFor('tui')).toBeNull();
		expect(lineFor('new-tui')).toBe('chief');
		t.setLive(null);
		expect(lineFor('new-tui')).toBeNull();
	});

	it('starts it with keep on and makes the thread with a first message when there is none', async () => {
		const t = rig();
		const b = await t.cs.ensure();
		expect(t.calls).toEqual(['start /h/chief cos=/h/chief keep=true', 'first COS_FIRST']);
		expect(b).toMatchObject({ thread: 'th-new', tui: 'tui-new' });
		expect(readCosState(t.file)?.threadId).toBe('th-new');
	});

	it('brings the one thread back on a new server after a restart', async () => {
		const t = rig({ threadId: 'th-1' });
		const b = await t.cs.ensure();
		expect(t.calls).toEqual(['start /h/chief cos=/h/chief keep=true', 'resume th-1']);
		expect(b.thread).toBe('th-1');
	});

	it('replaces a server whose socket does not answer, on the same thread', async () => {
		const t = rig({ live: LIVE, threadId: 'th-1' });
		await t.cs.ensure('/run/b1.sock');
		expect(t.calls).toEqual(['terminate b1', 'start /h/chief cos=/h/chief keep=true', 'resume th-1']);
	});

	it('starts a new thread when the old one cannot be resumed', async () => {
		const t = rig({ threadId: 'gone', resumeFails: true });
		const b = await t.cs.ensure();
		expect(t.calls).toEqual(['start /h/chief cos=/h/chief keep=true', 'resume gone', 'first COS_FIRST']);
		expect(b.thread).toBe('th-new');
	});

	it('says how to set it up when there is no CoS folder', async () => {
		const t = rig();
		writeFileSync(t.file, '{}');
		await expect(t.cs.ensure()).rejects.toThrow(/cos init/);
		expect(existsSync(t.file)).toBe(true);
	});
});

describe('terminalName', () => {
	it('makes a name hc accepts from the voice name', () => {
		expect(terminalName('Pernille')).toBe('pernille');
		expect(terminalName('Ærlige Åse Ødegård')).toBe('aerlige-ase-odegard');
		expect(terminalName('  ')).toBe('cos');
		expect(terminalName(undefined)).toBe('cos');
		expect(terminalName('x'.repeat(40))).toHaveLength(32);
	});
});
