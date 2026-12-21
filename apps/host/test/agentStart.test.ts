// term.start for a client that may ask twice: the folder is looked up first, a repeat finds the first
// terminal (also after a host restart), and the first message reaches every kind of agent. The fake hc keeps
// terminals across hosts and runs the folder look for real, in a home of the test's own.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppServer } from '@gjetr/codex';
import type { HostMessage } from '@gjetr/protocol';
import { PageRequest } from '@gjetr/protocol/v3';
import { LEDGER_FILE } from '../src/session/ledger.ts';
import { ManagedCodex, readBindings } from '../src/session/managed.ts';
import { agentArgv, trustOf } from '../src/session/start.ts';
import type { SessionDeps } from '../src/session/service.ts';
import { agentHost } from './agentHost.ts';

type Started = Extract<HostMessage, { t: 'term.started' }>;
type Term = Record<string, unknown> & { address: string; argv: string[]; state: string; labels: Record<string, string> };

/** What outlives a host: hc with its terminals, a home folder, and Codex's App Servers. */
function world() {
	const home = realpathSync(mkdtempSync(join(tmpdir(), 'gjetr-home-')));
	mkdirSync(join(home, 'code/demo/src'), { recursive: true });
	const terms: Term[] = [];
	let hosts: Array<ReturnType<typeof agentHost>> = [];
	const dir = mkdtempSync(join(tmpdir(), 'gjetr-agent-'));
	const codex: Array<{ method: string; params: Record<string, unknown> }> = [];
	const o = { runWaits: null as null | (() => Promise<void>), refuseConnects: 0, turnFails: null as null | Error, preflight: true, runFails: null as null | Error, runs: true, slow: false, dies: false, labelFails: 0 };
	const tell = (type: string, terminal: string, data: unknown): void => {
		for (const h of hosts) h.herdr.apply({ kind: 'event', event: { seq: 0, type, terminal, data } });
	};
	const hc = async (method: string, p: Record<string, unknown>): Promise<unknown> => {
		if (method === 'machine.exec') {
			const [cmd, ...args] = p.argv as string[];
			// ManagedCodex's own look at the machine asks for codex, which is not there: answered as if it were.
			if (args[2] === 'sh' && args[3] === 'codex') return { stdout: Buffer.from('os=Linux\nbin=/bin/codex\nver=codex-cli 0.178.0\nlisten=1\nremote=1\ndir=/run/x\nok\n').toString('base64') };
			if (p.on === 'mac') throw new Error('unreachable');
			const r = spawnSync(cmd!, args, { env: { PATH: process.env.PATH, HOME: home }, cwd: home });
			return { code: r.status, stdout: r.stdout.toString('base64') };
		}
		if (method === 'terminal.run') {
			if (!o.runs) throw o.runFails!;
			const address = `${p.on ? `${String(p.on)}/` : ''}t${terms.length + 1}`;
			const t = { address, argv: p.argv, cwd: p.cwd, state: 'live', labels: p.labels ?? {}, status: null, turn: 0, title: '', pid: 1, foreground: null, name: p.name ?? null } as unknown as Term;
			terms.push(t);
			await o.runWaits?.();
			tell('created', address, t);
			if (o.runFails) throw o.runFails;
			if (o.dies) queueMicrotask(() => ((t.state = 'finished'), tell('finished', address, {})));
			return t;
		}
		if (method === 'terminal.list') return { terminals: terms.filter((t) => !(o.slow && t.address.includes('/')) && (p.all || t.state === 'live') && Object.entries((p.labels ?? {}) as Record<string, string>).every(([k, v]) => t.labels[k] === v)) };
		if (method === 'terminal.label') {
			if ((p.labels as object)['gjetr.codex.thread' as never] && o.labelFails-- > 0) throw Object.assign(new Error('no answer'), { kind: 'timeout' });
			const t = terms.find((x) => x.address === p.terminal)!;
			t.labels = { ...t.labels, ...(p.labels as Record<string, string>) };
			tell('labels', t.address, { labels: t.labels });
		}
		if (method === 'terminal.kill') {
			const t = terms.find((x) => x.address === p.terminal)!;
			t.state = 'finished';
			tell('finished', t.address, {});
		}
		return {};
	};
	const connect = async (): Promise<AppServer> => {
		if (o.refuseConnects-- > 0) throw new Error('connect ENOENT');
		const on = new Map<string, (p: unknown) => void>();
		return {
			ended: null,
			on: (m: string, fn: (p: unknown) => void) => (on.set(m, fn), () => void on.delete(m)),
			onServerRequest: () => () => {},
			onEnd: () => () => {},
			close: () => {},
			request: async (method: string, params: Record<string, unknown>) => {
				codex.push({ method, params });
				if (method === 'thread/start') return { thread: { id: 'th' } };
				if (method === 'turn/start') {
					if (o.turnFails) throw o.turnFails;
					queueMicrotask(() => on.get('turn/started')?.({ threadId: 'th' }));
				}
				if (method === 'thread/resume') return { thread: { id: 'th', turns: [], cwd: '/w', status: { type: 'idle' } }, initialTurnsPage: { data: [], nextCursor: null } };
				return {};
			},
		} as unknown as AppServer;
	};
	let ids = 0;
	const host = (deps: Partial<SessionDeps> = {}) => {
		const h: ReturnType<typeof agentHost> = agentHost({
			dir, terms: terms.filter((t) => t.state === 'live'), hc,
			deps: { connectCodex: connect, managed: new ManagedCodex({ request: (async (m: string, p: Record<string, unknown> = {}) => hc(m, p)) as never, connect, newId: () => `b${++ids}`, now: () => 0, ...(deps.skipPermissions ? { skipPermissions: deps.skipPermissions } : {}) }), ...deps },
		});
		hosts = [h];
		const c = h.link();
		const start = (more: Record<string, unknown> = {}) => c.ask<Started & { code?: string; message?: unknown }>({ t: 'term.start', cwd: join(home, 'code/demo'), agent: 'claude', ...more });
		return { h, c, start };
	};
	const trust = (projects: Record<string, unknown>) => writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects }));
	return { home, terms, codex, o, host, trust };
}

describe('term.start: the words', () => {
	it('gives the prompt after --, so one that starts with a dash is not a flag, and model and effort as flags', async () => {
		const w = world();
		const { start } = w.host();
		await start({ prompt: '--help me with this', model: 'opus', effort: 'high' });
		expect(w.terms[0]!.argv).toEqual(['claude', '--model=opus', '--effort=high', '--', '--help me with this']);
		await start({ agent: 'codex-plain', prompt: '- do it', model: 'gpt-x', effort: 'low' });
		expect(w.terms[1]!.argv).toEqual(['codex', '--model=gpt-x', '-c', 'model_reasoning_effort=low', '--', '- do it']);
		await start({});
		expect(w.terms[2]!.argv).toEqual(['claude']);
		expect(await start({ agent: 'shell', model: 'opus' })).toMatchObject({ t: 'error', code: 'unsupported' });
		expect(agentArgv('claude', { skipPermissions: true }, 'x')).toEqual(['claude', '--dangerously-skip-permissions', '--', 'x']);
	});

	it('takes no model, effort or origin that could be read as something else', () => {
		const ok = (more: Record<string, unknown>) => PageRequest.safeParse({ t: 'term.start', cwd: '/w', agent: 'claude', ...more }).success;
		expect(ok({ model: 'claude-opus-4-5[1m]', effort: 'xhigh', origin: 'mcp' })).toBe(true);
		for (const more of [{ model: '--dangerously-skip-permissions' }, { model: 'a b' }, { effort: 'high"' }, { origin: 'MCP server' }]) expect(ok(more)).toBe(false);
	});

	it('labels the terminal with what asked for it', async () => {
		const w = world();
		const { start } = w.host();
		await start({ origin: 'mcp', spaceId: 'sp' });
		expect(w.terms[0]!.labels).toEqual({ 'gjetr.origin': 'mcp', 'herdr.space': 'sp' });
		await start({});
		expect(w.terms[1]!.labels).toEqual({});
	});
});

describe('term.start: the folder', () => {
	it('starts nothing in a folder that is not there', async () => {
		const w = world();
		const { start } = w.host();
		for (const agent of ['claude', 'codex', 'codex-plain', 'shell']) {
			expect(await start({ agent, cwd: join(w.home, 'nope') })).toMatchObject({ t: 'error', code: 'no-folder' });
		}
		expect(w.terms).toEqual([]);
	});

	it('takes ~ from the machine’s own home', async () => {
		const w = world();
		await w.host().start({ cwd: '~/code/demo' });
		expect(w.terms[0]).toMatchObject({ cwd: join(w.home, 'code/demo') });
	});

	it('says when Claude does not trust it, and starts all the same', async () => {
		const w = world();
		const { start } = w.host();
		expect(await start()).toMatchObject({ addr: 't1', trust: 'untrusted' });
		w.trust({ [join(w.home, 'code/demo')]: { hasTrustDialogAccepted: false } });
		expect(await start()).toMatchObject({ addr: 't2', trust: 'untrusted' });
		w.trust({ [join(w.home, 'code')]: { hasTrustDialogAccepted: true }, [join(w.home, 'code/demo')]: { hasTrustDialogAccepted: false } });
		expect(await start({ cwd: join(w.home, 'code/demo/src') })).toMatchObject({ addr: 't3', trust: 'trusted' });
		symlinkSync(join(w.home, 'code/demo'), join(w.home, 'link'));
		expect(await start({ cwd: join(w.home, 'link') })).toMatchObject({ trust: 'trusted' });
		writeFileSync(join(w.home, '.claude.json'), '{ broken');
		expect(await start()).toMatchObject({ trust: 'unknown' });
		expect((await start({ agent: 'shell' })).trust).toBeUndefined();
	});

	it('leaves it to the start itself when the machine does not say', async () => {
		const w = world();
		expect(await w.host().start({ machine: 'mac' })).toMatchObject({ addr: 'mac/t1', trust: 'unknown' });
	});

	it('does not take a neighbour’s trust for the folder’s', () => {
		const file = JSON.stringify({ projects: { '/w/app': { hasTrustDialogAccepted: true } } });
		expect(trustOf(file, ['/w/app/x'])).toBe('trusted');
		expect(trustOf(file, ['/w/app2'])).toBe('untrusted');
		expect(trustOf(file, ['/w'])).toBe('untrusted');
	});
});

describe('term.start: a folder’s name', () => {
	const at = (address: string, cwd: string) => ({ address, argv: ['sh'], cwd, state: 'live', labels: {}, status: null, turn: 0, title: '', pid: 1, foreground: null }) as unknown as Term;

	it('is the one folder the host knows by it on that machine', async () => {
		const w = world();
		w.terms.push(at('t1', join(w.home, 'code/demo')), at('t2', join(w.home, 'code/demo')), at('mac/t3', '/Users/user/demo'));
		const { start, h } = w.host();
		expect(await start({ cwd: 'demo', startId: 's1' })).toMatchObject({ t: 'term.started' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code/demo'));
		await h.settle();
		h.herdr.apply({ kind: 'doc', value: { spaces: [{ id: 's', name: 'S', folder: `${join(w.home, 'code/demo/src')}/`, tabs: [] }] } });
		await start({ cwd: 'SRC', startId: 's2' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code/demo/src'));
	});

	it('starts nothing when it is none or several, and gives the folders to choose from', async () => {
		const w = world();
		w.terms.push(at('t1', '/w/a/api'), at('t2', '/w/b/api'), at('t3', '/w/web'), at('mac/t4', '/Users/user/ios'));
		const { start } = w.host();
		expect(await start({ cwd: 'api', startId: 's1' })).toEqual({ message: expect.stringContaining('Nothing was started'), folders: ['/w/a/api', '/w/b/api'] });
		expect(await start({ cwd: 'ios', startId: 's2' })).toEqual({ message: expect.stringContaining('Nothing was started'), folders: ['/w/a/api', '/w/b/api', '/w/web'] });
		expect(await start({ cwd: 'nope', machine: 'mac', startId: 's3' })).toMatchObject({ folders: ['/Users/user/ios'] });
		expect(w.terms).toHaveLength(4);
	});

	it('is a path from the home folder to a client that sends no startId, as before', async () => {
		const w = world();
		w.terms.push(at('t1', '/w/code'));
		await w.host().start({ cwd: 'code' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code'));
	});
});

describe('term.start: asked for twice', () => {
	it('answers the first terminal, at once, later, and after a host restart', async () => {
		const w = world();
		const { h, c, start } = w.host();
		let go = (): void => {};
		w.o.runWaits = () => new Promise<void>((r) => (go = r));
		const ask = { t: 'term.start', cwd: join(w.home, 'code/demo'), agent: 'claude', startId: 's1', prompt: 'set it up' };
		const one = c.post(ask);
		const two = c.post(ask);
		await h.settle();
		go();
		await h.settle();
		expect(one()).toMatchObject({ t: 'term.started', addr: 't1', message: { promptId: 's1', state: 'handed-over' } });
		expect(two()).toMatchObject({ t: 'term.started', addr: 't1', again: true });
		w.o.runWaits = null;
		expect(await start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true });
		expect(await w.host().start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true });
		expect(w.terms).toHaveLength(1);
	});

	it('finds the terminal of a start whose host stopped before hc answered', async () => {
		const w = world();
		const first = w.host();
		w.o.runWaits = () => new Promise<never>(() => {});
		first.c.post({ t: 'term.start', cwd: join(w.home, 'code/demo'), agent: 'claude', startId: 's1', prompt: 'set it up' });
		await first.h.settle();
		expect(w.terms).toHaveLength(1);
		w.o.runWaits = null;
		expect(await w.host().start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true, message: { state: 'handed-over' } });
		expect(w.terms).toHaveLength(1);
	});

	it('refuses the id for another start', async () => {
		const w = world();
		const { start } = w.host();
		await start({ startId: 's1', prompt: 'one' });
		expect(await start({ startId: 's1', prompt: 'two' })).toMatchObject({ t: 'error', code: 'prompt-id-used' });
		expect(await start({ startId: 's1', prompt: 'one', agent: 'codex' })).toMatchObject({ t: 'error', code: 'prompt-id-used' });
		expect(w.terms).toHaveLength(1);
	});
});

describe('term.start: one that may have started', () => {
	const lost = (message = 'lost the line to mac during the call') => Object.assign(new Error(message), { kind: 'unavailable', hint: 'it may have happened there; check, then retry' });

	it('says so, starts no other while hc does not list it, and finds it once it does', async () => {
		const w = world();
		const { start, c } = w.host();
		const ask = { machine: 'mac', startId: 's1', prompt: 'set it up' };
		Object.assign(w.o, { runFails: lost(), slow: true });
		expect(await start(ask)).toMatchObject({ t: 'error', code: 'start-unknown', message: expect.stringContaining('may have started') });
		w.o.runFails = null;
		expect(await start(ask)).toMatchObject({ t: 'error', code: 'start-unknown', message: expect.stringContaining('nothing more was done') });
		expect(c.error(await c.receipt('s1'))).toBe('start-unknown');
		expect(await w.host().start(ask)).toMatchObject({ code: 'start-unknown' });
		expect(await start({ ...ask, prompt: 'something else' })).toMatchObject({ code: 'prompt-id-used' });
		expect(w.terms.map((t) => t.address)).toEqual(['mac/t1']);
		w.o.slow = false;
		expect(await w.host().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true, state: 'running', message: { promptId: 's1', state: 'handed-over' } });
		expect(w.terms).toHaveLength(1);
	});

	it('is not said of one hc answered, though its machine is slow to list it later', async () => {
		const w = world();
		const ask = { machine: 'mac', startId: 's1', prompt: 'set it up' };
		await w.host().start(ask);
		w.o.slow = true;
		expect(await w.host().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true });
		w.terms[0]!.state = 'finished';
		expect(await w.host().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true, state: 'unknown' });
		expect(w.terms).toHaveLength(1);
	});

	it('is not said when hc’s error proves nothing started: the same startId then starts it', async () => {
		const w = world();
		const { start } = w.host();
		Object.assign(w.o, { runs: false, runFails: Object.assign(new Error('no program called claude'), { kind: 'spawn_failed' }) });
		expect(await start({ startId: 's1' })).toMatchObject({ t: 'error', code: 'unavailable' });
		expect(w.terms).toHaveLength(0);
		w.o.runFails = Object.assign(new Error('the holder did not answer'), { kind: 'spawn_failed' });
		expect(await start({ startId: 's2' })).toMatchObject({ t: 'error', code: 'start-unknown' });
		Object.assign(w.o, { runs: true, runFails: null });
		expect(await start({ startId: 's1' })).toMatchObject({ t: 'term.started', addr: 't1', state: 'running' });
	});

	it('is the same for a managed Codex', async () => {
		const w = world();
		w.o.runFails = Object.assign(new Error('registry persistence timed out'), { kind: 'unavailable' });
		w.o.runs = false;
		const ask = { agent: 'codex', prompt: 'x', startId: 's1' };
		expect(await w.host().start(ask)).toMatchObject({ code: 'start-unknown' });
		Object.assign(w.o, { runs: true, runFails: null });
		expect(await w.host().start(ask)).toMatchObject({ code: 'start-unknown' });
		expect(w.terms).toHaveLength(0);
	});

	it('is not begun when it cannot be written down that it was', async () => {
		const w = world();
		const { start, h } = w.host();
		mkdirSync(join(h.dir, LEDGER_FILE));
		for (const agent of ['claude', 'codex']) expect(await start({ agent, startId: `s-${agent}`, prompt: 'x' })).toMatchObject({ t: 'error', code: 'unavailable', message: expect.stringContaining('nothing was started') });
		expect(w.terms).toHaveLength(0);
	});

	it('is the old error to a client that sends no startId', async () => {
		const w = world();
		w.o.runFails = lost();
		expect(await w.host().start()).toMatchObject({ t: 'error', code: 'unavailable', message: 'lost the line to mac during the call' });
	});
});

describe('term.start: an agent that ends', () => {
	it('at once is said to have, and its message not to be known to have arrived', async () => {
		const w = world();
		w.o.dies = true;
		const { start, c } = w.host();
		const ask = { startId: 's1', prompt: 'set it up' };
		const over = { addr: 't1', state: 'ended', message: { state: 'unknown', reason: 'Its agent ended before the conversation showed it.' } };
		expect(await start(ask)).toMatchObject(over);
		expect(await start(ask)).toMatchObject({ ...over, again: true });
		expect(await w.host().start(ask)).toMatchObject({ ...over, again: true });
		expect(await c.receipt('s1')).toMatchObject({ state: 'unknown' });
		expect(w.terms).toHaveLength(1);
	});

	it('later leaves a prompt it was not seen to get unknown', async () => {
		const h = agentHost();
		const c = h.link();
		expect(await c.send('p1', 'deploy')).toMatchObject({ state: 'handed-over' });
		h.herdr.apply({ kind: 'event', event: { seq: 0, type: 'finished', terminal: 't3', data: {} } });
		await h.settle();
		expect(await c.receipt('p1')).toMatchObject({ state: 'unknown' });
	});
});

describe('term.start: managed Codex', () => {
	it('gets its first message once its server listens, with the model and effort, and its origin on both terminals', async () => {
		const w = world();
		w.o.refuseConnects = 2;
		const { c, start } = w.host();
		const r = await start({ agent: 'codex', prompt: 'write the tests', model: 'gpt-x', effort: 'high', origin: 'mcp', startId: 's1' });
		expect(r).toMatchObject({ t: 'term.started', addr: 't2', message: { promptId: 's1', state: 'handed-over', addr: 't2' } });
		expect(w.codex.filter((x) => /start$/.test(x.method))).toEqual([
			{ method: 'thread/start', params: { cwd: join(w.home, 'code/demo'), model: 'gpt-x', config: { model_reasoning_effort: 'high' } } },
			{ method: 'turn/start', params: expect.objectContaining({ threadId: 'th', input: [{ type: 'text', text: 'write the tests', text_elements: [] }], clientUserMessageId: 'gjetr:h:s1' }) },
		]);
		expect(w.terms.map((t) => t.labels['gjetr.origin'])).toEqual(['mcp', 'mcp']);
		expect(await start({ agent: 'codex', prompt: 'write the tests', model: 'gpt-x', effort: 'high', origin: 'mcp', startId: 's1' })).toMatchObject({ addr: 't2', again: true });
		expect(await c.receipt('s1')).toMatchObject({ state: 'handed-over' });
		expect(w.codex.filter((x) => x.method === 'turn/start')).toHaveLength(1);
		expect(w.terms).toHaveLength(2);
	});

	it.each([1, 3])('is sent once also when the thread label fails %i times after Codex took it', async (labelFails) => {
		const w = world();
		w.o.labelFails = labelFails;
		const ask = { agent: 'codex', prompt: 'write the tests', startId: 's1' };
		const { start, c } = w.host();
		expect(await start(ask)).toMatchObject({ t: 'term.started', addr: 't2', message: { state: 'handed-over' } });
		expect(await start(ask)).toMatchObject({ again: true, message: { state: 'handed-over' } });
		expect(await w.host().start(ask)).toMatchObject({ again: true, message: { state: 'handed-over' } });
		expect(await c.receipt('s1')).toMatchObject({ state: 'handed-over' });
		expect(w.codex.map((x) => x.method).filter((m) => /start$/.test(m))).toEqual(['thread/start', 'turn/start']);
	});

	it('started without one is an empty session to read, and takes its first by address, at the address it had then', async () => {
		const w = world();
		const { c, start } = w.host();
		expect(await start({ agent: 'codex' })).toMatchObject({ addr: 't1' });
		expect(await c.ask({ t: 'agent.read', addr: 't1', turns: 3 })).toMatchObject({ agent: 'codex', turns: [], earlier: 0, messages: [] });
		expect(await c.send('p1', 'write the tests', { addr: 't1' })).toMatchObject({ state: 'handed-over', addr: 't2' });
		expect(await c.send('p2', 'write the tests', { addr: 't1' })).toMatchObject({ repeatOf: 'p1' });
		expect(await c.ask({ t: 'agent.read', addr: 't1', turns: 3 })).toMatchObject({ addr: 't2', messages: [{ promptId: 'p1', state: 'handed-over' }] });
		expect(w.codex.filter((x) => x.method === 'turn/start')).toHaveLength(1);
	});

	it('sends it after a restart that came before it was sent, and never twice when it may have been', async () => {
		const w = world();
		w.o.refuseConnects = Infinity;
		const ask = { agent: 'codex', prompt: 'write the tests', startId: 's1' };
		const first = w.host();
		first.c.post({ t: 'term.start', cwd: join(w.home, 'code/demo'), ...ask });
		await first.h.settle();
		expect(w.terms).toHaveLength(1);
		w.o.refuseConnects = 0;
		w.o.turnFails = new Error('timeout: turn/start');
		expect(await w.host().start(ask)).toMatchObject({ again: true, message: { state: 'unknown' } });
		w.o.turnFails = null;
		expect(await w.host().start(ask)).toMatchObject({ again: true, message: { state: 'unknown' } });
		expect(w.codex.filter((x) => x.method === 'turn/start')).toHaveLength(1);
	});

	it('runs without asking for permission only for the origin the host’s own setting names', async () => {
		const w = world();
		const { start, h } = w.host({ skipPermissions: (origin) => origin === 'mcp' });
		await start({ origin: 'mcp', prompt: 'x' });
		await start({ prompt: 'x' });
		// Asking for it over the wire changes nothing: there is no such field.
		await start({ prompt: 'x', skipPermissions: true });
		await start({ origin: 'mcp', agent: 'codex-plain' });
		await start({ origin: 'mcp', agent: 'shell' });
		expect(w.terms.map((t) => t.argv.filter((a) => a.startsWith('--dangerously')))).toEqual([['--dangerously-skip-permissions'], [], [], ['--dangerously-bypass-approvals-and-sandbox'], []]);
		await start({ origin: 'mcp', agent: 'codex', prompt: 'y' });
		await start({ agent: 'codex', prompt: 'z' });
		expect(w.codex.filter((x) => x.method === 'thread/start').map((x) => x.params)).toEqual([
			{ cwd: join(w.home, 'code/demo'), approvalPolicy: 'never', sandbox: 'danger-full-access' },
			{ cwd: join(w.home, 'code/demo') },
		]);
		expect(h.logs.find((l) => l.includes('starts'))).toBe(`session: cli mcp starts claude in ${join(w.home, 'code/demo')} (mcp), 1 characters, "x": t1, folder untrusted, without permission prompts, message start-${h.logs.join().match(/start-(\S+)/)![1]} handed-over`);
	});

	it('follows the setting at its first message, not the one it was started under', async () => {
		const w = world();
		await w.host({ skipPermissions: () => true }).start({ origin: 'mcp', agent: 'codex' });
		expect(w.terms[0]!.labels).toMatchObject({ 'gjetr.codex.permissions': 'skip' });
		await w.host({ skipPermissions: () => false }).c.send('p1', 'x', { addr: 't1' });
		expect(w.codex.find((x) => x.method === 'thread/start')!.params).toEqual({ cwd: join(w.home, 'code/demo') });
	});

	it('starts without asking for permission only when its binding says so', () => {
		const base = { address: 't1', name: null, argv: [], cwd: '/w', state: 'live', status: null, labels: { 'gjetr.codex': 'b', 'gjetr.codex.role': 'server', 'gjetr.codex.sock': '/s', 'gjetr.codex.bin': '/c' } };
		const read = (labels: Record<string, string>) => readBindings([{ ...base, labels: { ...base.labels, ...labels } } as never]).get('b')!.options;
		expect(read({})).toEqual({});
		expect(read({ 'gjetr.codex.permissions': 'skip' })).toEqual({ skipPermissions: true });
	});
});
