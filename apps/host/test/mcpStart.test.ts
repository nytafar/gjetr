// start_agent_session end to end, on a fake hc that keeps its terminals and looks at folders for real.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionDeps } from '../src/session/service.ts';
import { closeAll, mcpOver, ownDirs } from './mcpWorld.ts';
import { world } from './startWorld.ts';

afterEach(closeAll);

const MACHINES = [{ name: 'mac', state: 'connected', target: 'mac', id: 'm-mac', host: 'mac', version: '1' }, { name: 'studio', state: 'unreachable', why: 'timed out', target: 'studio', id: 'm-studio', host: 'studio', version: '1' }];
async function begin(o: { deps?: Partial<SessionDeps>; w?: ReturnType<typeof world>; dir?: string } = {}) {
	const w = o.w ?? world();
	const { h } = w.host(o.deps);
	const m = await mcpOver(h, { machines: MACHINES, ...(o.dir ? { dir: o.dir } : {}) });
	const c = await m.chat();
	return { w, h, m, start: (more: Record<string, unknown> = {}) => c.call('start_agent_session', { folder: join(w.home, 'code/demo'), message: 'Fix the tests', ...more }), call: c.call };
}

describe('start_agent_session', () => {
	it('starts Claude with its first message, marked as from a chat', async () => {
		const { w, start, call, m } = await begin();
		w.trust({ [join(w.home, 'code/demo')]: { hasTrustDialogAccepted: true } });
		const r = await start({ name: 'fixer', model: 'opus', effort: 'high' });
		expect(r).toMatchObject({ isError: false, out: { started: true, session_id: 'box/t1', session: { id: 'box/t1', name: 'fixer', origin: 'chat' }, first_message: { delivery: 'sent' }, reason: 'not_begun' } });
		expect(w.terms).toHaveLength(1);
		expect(w.terms[0]).toMatchObject({ argv: ['claude', '--model=opus', '--effort=high', '--', 'Fix the tests'], labels: { 'gjetr.origin': 'mcp' } });
		expect((await call('find_agent_sessions', { origin: 'chat' })).out.sessions).toHaveLength(1);
		expect(m.logs.at(-1)).toMatch(/^mcp: test-chat starts claude on box \(mcp-\S+\): started box\/t1, first message sent$/);
		expect(readFileSync(join(m.dir, 'mcp-starts.json'), 'utf8')).not.toContain('Fix the tests');
	});

	it('says that an untrusted folder holds it up', async () => {
		const { w, start } = await begin();
		w.trust({});
		expect(await start()).toMatchObject({ isError: false, out: { started: true, reason: 'folder_not_trusted', first_message: { delivery: 'sent' } } });
	});

	it('gives a managed Codex its first message', async () => {
		const { w, start } = await begin();
		const r = await start({ agent: 'codex' });
		expect(r).toMatchObject({ isError: false, out: { started: true, first_message: { delivery: expect.stringMatching(/^(sent|delivered)$/) } } });
		expect(w.codex.filter((c) => c.method === 'turn/start')).toHaveLength(1);
	});

	it('leaves skipping permissions to the host', async () => {
		const { w, start } = await begin({ deps: { permissions: (origin) => (origin === 'mcp' ? 'auto' : undefined) } });
		await start();
		expect(w.terms[0]!.argv).toContain('--permission-mode=auto');
		// The SDK refuses an argument the tool does not have, in words of its own (not our JSON).
		await expect(start({ skip_permissions: true, message: 'Something else' })).rejects.toThrow('Input vali');
		expect(w.terms).toHaveLength(1);
	});

	it('is one start when asked for twice, also at the same time', async () => {
		const { w, start } = await begin();
		const [a, b] = await Promise.all([start(), start()]);
		expect(w.terms).toHaveLength(1);
		expect([a.out.already_started, b.out.already_started].filter(Boolean)).toHaveLength(1);
		const c = await start();
		expect(c).toMatchObject({ isError: false, out: { started: true, already_started: true, session_id: 'box/t1', first_message: { message_id: a.out.first_message.message_id } } });
		expect(c.out.summary).toContain('No second session was started');
		await start({ message: 'Something else' });
		expect(w.terms).toHaveLength(2);
	});

	it('is a new start again once the ten minutes are over', async () => {
		const { w, h, start } = await begin();
		await start();
		h.clock.advance(11 * 60_000);
		expect((await start()).out.already_started).toBeUndefined();
		expect(w.terms).toHaveLength(2);
	});

	it('is `start_unknown` when hc does not say, and the retry finds the first, also from a new MCP server', async () => {
		const { w, m, start } = await begin();
		w.o.runFails = Object.assign(new Error('no answer'), { kind: 'timeout' });
		const r = await start();
		expect(r).toMatchObject({ isError: true, out: { reason: 'start_unknown' } });
		expect(r.out.started).toBeUndefined();
		expect(w.terms).toHaveLength(1);
		w.o.runFails = null;
		await m.stopMcp();
		await closeAll();
		const next = await begin({ w, dir: m.dir });
		const again = await next.start();
		expect(again).toMatchObject({ isError: false, out: { started: true, already_started: true, session_id: 'box/t1' } });
		expect(w.terms).toHaveLength(1);
	});

	it('stays `start_unknown` while hc does not list it, and never starts a second one', async () => {
		const { w, start } = await begin();
		w.o.runFails = Object.assign(new Error('no answer'), { kind: 'timeout' });
		await start();
		w.o.runFails = null;
		const [gone] = w.terms.splice(0);
		expect(await start()).toMatchObject({ isError: true, out: { reason: 'start_unknown' } });
		expect(w.terms).toHaveLength(0);
		w.terms.push(gone!);
		expect((await start()).out).toMatchObject({ already_started: true });
	});

	it('is `start_unknown` in time when the host does not answer', async () => {
		const { w, h, start } = await begin();
		w.o.runWaits = () => new Promise(() => {});
		const began = h.clock.now();
		expect(await start()).toMatchObject({ isError: true, out: { reason: 'start_unknown' } });
		expect(h.clock.now() - began).toBeLessThan(23_000);
		expect(await start()).toMatchObject({ out: { reason: 'start_unknown' } });
		expect(w.terms).toHaveLength(1);
	});

	it('says when the first one has ended, starts nothing for that call, and starts anew for the next', async () => {
		const { w, h, start } = await begin();
		await start();
		w.terms[0]!.state = 'finished';
		h.herdr.apply({ kind: 'event', event: { type: 'finished', terminal: 't1', data: {} } as never });
		expect(await start()).toMatchObject({ isError: false, out: { already_started: true, reason: 'session_ended' } });
		expect(w.terms).toHaveLength(1);
		expect((await start()).out.already_started).toBeUndefined();
		expect(w.terms).toHaveLength(2);
	});

	it('says when the agent ended at once', async () => {
		const { w, start } = await begin();
		w.o.dies = true;
		expect((await start()).out).toMatchObject({ started: true, reason: 'ended_at_once' });
	});

	it('says no, and starts nothing, for a folder it cannot tell or find and a machine it cannot reach', async () => {
		const w = world();
		mkdirSync(join(w.home, 'work/demo'), { recursive: true });
		const at = (address: string, cwd: string) => ({ address, argv: ['sh'], cwd, state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 1, foreground: null }) as never;
		w.terms.push(at('t1', join(w.home, 'code/demo')), at('t2', join(w.home, 'work/demo')), at('t3', '/w/shared'), at('mac/t1', '/x/shared'), at('mac/t2', '/x/only-mac'));
		const { start } = await begin({ w });
		const no = async (more: Record<string, unknown>) => {
			const r = await start(more);
			expect(r).toMatchObject({ isError: true, out: { started: false } });
			expect(r.out.summary).toContain('Nothing was started.');
			return r.out;
		};
		expect(await no({ folder: 'demo' })).toMatchObject({ reason: 'folder_ambiguous', candidates: [{ machine: 'box' }, { machine: 'box' }] });
		expect(await no({ folder: 'shared' })).toMatchObject({ reason: 'folder_ambiguous', candidates: [{ machine: 'box', folder: '/w/shared' }, { machine: 'mac', folder: '/x/shared' }] });
		expect(await no({ folder: 'dmeo' })).toMatchObject({ reason: 'folder_not_found', candidates: [{ folder: join(w.home, 'code/demo') }, { folder: join(w.home, 'work/demo') }] });
		expect(await no({ folder: join(w.home, 'nope') })).toMatchObject({ reason: 'folder_missing' });
		expect(await no({ folder: 'a/b' })).toMatchObject({ reason: 'folder_not_found' });
		expect(await no({ machine: 'studio' })).toMatchObject({ reason: 'machine_unreachable' });
		expect(await no({ machine: 'desktop' })).toMatchObject({ reason: 'unknown_machine' });
		expect(await no({ machine: 'mac', agent: 'codex' })).toMatchObject({ reason: 'agent_unavailable' });
		expect(await no({ message: 'x'.repeat(32_001) })).toMatchObject({ reason: 'message_too_long' });
		expect(w.terms).toHaveLength(5);
		// The one machine that knows the folder is where it goes.
		expect((await start({ folder: 'only-mac' })).out).toMatchObject({ started: true, session_id: 'mac/t6' });
	});

	it('takes a path for one on its own machine, and says where else that path is known', async () => {
		const w = world();
		const at = (address: string, cwd: string) => ({ address, argv: ['sh'], cwd, state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 1, foreground: null }) as never;
		const here = join(w.home, 'code/demo');
		w.terms.push(at('mac/t1', here), at('mac/t2', '/x/only-mac'));
		const { start } = await begin({ w });
		expect((await start()).out.session_id).toMatch(/^box\//);
		expect((await start({ folder: '/x/only-mac' })).out).toMatchObject({ started: false, reason: 'folder_missing', candidates: [{ machine: 'mac', folder: '/x/only-mac' }] });
		expect((await start({ folder: '/x/only-mac', machine: 'mac' })).out.session_id).toMatch(/^mac\//);
	});

	it('says that another name makes it a new start, and it does', async () => {
		const { w, start } = await begin();
		w.o.runFails = Object.assign(new Error('no answer'), { kind: 'timeout' });
		await start();
		w.o.runFails = null;
		w.terms.splice(0);
		expect((await start()).out).toMatchObject({ reason: 'start_unknown', summary: expect.stringContaining('a different name makes this a new start') });
		expect((await start({ name: 'second' })).out).toMatchObject({ started: true });
		expect((await start({ name: 'second' })).out).toMatchObject({ already_started: true, summary: expect.stringContaining('give it a different name') });
		expect(w.terms).toHaveLength(1);
		await expect(start({ name: 'Third try' })).rejects.toThrow('Input vali');
		expect(w.terms).toHaveLength(1);
	});

	it('sets a damaged list of starts aside, says which file, and goes on', async () => {
		const dir = ownDirs();
		const file = join(dir, 'mcp-starts.json');
		writeFileSync(file, '');
		const { w, m, start } = await begin({ dir });
		expect((await start()).out).toMatchObject({ started: true });
		expect(existsSync(`${file}.bad`)).toBe(true);
		expect(m.logs.join('\n')).toContain(file);
		expect((await start()).out).toMatchObject({ already_started: true });
		expect(w.terms).toHaveLength(1);
	});

	it('refuses to start what it cannot write down', async () => {
		const dir = ownDirs();
		mkdirSync(join(dir, 'mcp-starts.json'));
		const { w, start } = await begin({ dir });
		expect(await start()).toMatchObject({ isError: true, out: { started: false, reason: 'cannot_record' } });
		expect(w.terms).toHaveLength(0);
	});
});
