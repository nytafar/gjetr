// term.start for a client that may ask twice: the folder is looked up first, a repeat finds the first
// terminal (also after a host restart), and the first message reaches every kind of agent. The fake hc keeps
// terminals across hosts and runs the folder look for real, in a home of the test's own. `w.starts()` is the
// start module alone; `w.host()` is the whole session service over a link, for what the two do together.
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PageRequest } from '@gjetr/protocol/v3';
import { LEDGER_FILE } from '../src/session/ledger.ts';
import { readBindings } from '../src/session/managed.ts';
import { trustOf } from '../src/session/folders.ts';
import { agentHost, claude, micro } from './agentHost.ts';
import { world, type Term } from './startWorld.ts';

describe('term.start: the words', () => {
	it('gives the prompt after --, so one that starts with a dash is not a flag, and model and effort as flags', async () => {
		const w = world();
		const { start } = w.starts();
		await start({ prompt: '--help me with this', model: 'opus', effort: 'high' });
		expect(w.terms[0]!.argv).toEqual(['claude', '--model=opus', '--effort=high', '--', '--help me with this']);
		await start({ agent: 'codex-plain', prompt: '- do it', model: 'gpt-x', effort: 'low' });
		expect(w.terms[1]!.argv).toEqual(['codex', '--model=gpt-x', '-c', 'model_reasoning_effort=low', '--', '- do it']);
		await start({});
		expect(w.terms[2]!.argv).toEqual(['claude']);
		expect(await start({ agent: 'shell', model: 'opus' })).toMatchObject({ t: 'error', code: 'unsupported' });
	});

	it('takes no model, effort or origin that could be read as something else', () => {
		const ok = (more: Record<string, unknown>) => PageRequest.safeParse({ t: 'term.start', cwd: '/w', agent: 'claude', ...more }).success;
		expect(ok({ model: 'claude-opus-4-5[1m]', effort: 'xhigh', origin: 'mcp' })).toBe(true);
		for (const more of [{ model: '--dangerously-skip-permissions' }, { model: 'a b' }, { effort: 'high"' }, { origin: 'MCP server' }]) expect(ok(more)).toBe(false);
	});

	it('labels the terminal with what asked for it', async () => {
		const w = world();
		const { start } = w.starts();
		await start({ origin: 'mcp', spaceId: 'sp' });
		expect(w.terms[0]!.labels).toEqual({ 'gjetr.origin': 'mcp', 'herdr.space': 'sp' });
		await start({});
		expect(w.terms[1]!.labels).toEqual({});
	});

	it('gives the terminal its name and its space, and a managed Codex’s to the terminal the user sees', async () => {
		const w = world();
		const { start } = w.host();
		await start({ spaceId: 'sp', name: 'fixer' });
		await start({ agent: 'shell', spaceId: 'sp', name: 'sh-1' });
		expect(w.terms.map((t) => [t.name, t.labels])).toEqual([['fixer', { 'herdr.space': 'sp' }], ['sh-1', { 'herdr.space': 'sp' }]]);
		await start({ agent: 'codex', spaceId: 'sp', name: 'Test writer', prompt: 'write the tests' });
		const [server, tui] = w.terms.slice(2);
		expect(server!.labels).toMatchObject({ 'gjetr.codex.role': 'server', 'gjetr.codex.scope': 'space:sp', 'gjetr.codex.name': 'Test writer' });
		expect(server!.labels['herdr.space']).toBeUndefined();
		expect(tui).toMatchObject({ name: 'test-writer', labels: { 'gjetr.codex.role': 'tui', 'herdr.space': 'sp' } });
	});
});

describe('term.start: the folder', () => {
	it('starts nothing in a folder that is not there', async () => {
		const w = world();
		const { start } = w.starts();
		for (const agent of ['claude', 'codex', 'codex-plain', 'shell']) {
			expect(await start({ agent, cwd: join(w.home, 'nope') })).toMatchObject({ t: 'error', code: 'no-folder' });
		}
		expect(w.terms).toEqual([]);
	});

	it('takes ~ from the machine’s own home', async () => {
		const w = world();
		await w.starts().start({ cwd: '~/code/demo' });
		expect(w.terms[0]).toMatchObject({ cwd: join(w.home, 'code/demo') });
	});

	it('says when Claude does not trust it, and starts all the same', async () => {
		const w = world();
		const { start } = w.starts();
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
		expect(await w.starts().start({ machine: 'mac' })).toMatchObject({ addr: 'mac/t1', trust: 'unknown' });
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
		const { start, herdr, settle } = w.starts();
		expect(await start({ cwd: 'demo', startId: 's1' })).toMatchObject({ t: 'term.started' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code/demo'));
		await settle();
		herdr.apply({ kind: 'doc', value: { spaces: [{ id: 's', name: 'S', folder: `${join(w.home, 'code/demo/src')}/`, tabs: [] }] } });
		await start({ cwd: 'SRC', startId: 's2' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code/demo/src'));
	});

	it('starts nothing when it is none or several, and gives the folders to choose from', async () => {
		const w = world();
		w.terms.push(at('t1', '/w/a/api'), at('t2', '/w/b/api'), at('t3', '/w/web'), at('mac/t4', '/Users/user/ios'));
		const { start } = w.starts();
		expect(await start({ cwd: 'api', startId: 's1' })).toEqual({ message: expect.stringContaining('Nothing was started'), folders: ['/w/a/api', '/w/b/api'] });
		expect(await start({ cwd: 'ios', startId: 's2' })).toEqual({ message: expect.stringContaining('Nothing was started'), folders: ['/w/a/api', '/w/b/api', '/w/web'] });
		expect(await start({ cwd: 'nope', machine: 'mac', startId: 's3' })).toMatchObject({ folders: ['/Users/user/ios'] });
		expect(w.terms).toHaveLength(4);
	});

	it('is refused over the wire with its code, the words and the folders, and nothing else', async () => {
		const w = world();
		w.terms.push(at('t1', '/w/a/api'), at('t2', '/w/b/api'));
		const { start, c, h } = w.host();
		await start({ cwd: 'api', startId: 's1' });
		await start({ cwd: 'ios', startId: 's2' });
		expect(c.out).toEqual([
			{ t: 'rep', rid: 'mcp-1', code: 'ambiguous-folder', body: { message: '2 folders are called api on h. Nothing was started; give the path of one.', folders: ['/w/a/api', '/w/b/api'] } },
			{ t: 'rep', rid: 'mcp-2', code: 'no-folder', body: { message: 'No folder called ios is known on h. Nothing was started; give its path.', folders: ['/w/a/api', '/w/b/api'] } },
		]);
		expect(h.logs).toEqual([
			'session: cli mcp starts claude in api: not started (ambiguous-folder): 2 folders are called api on h. Nothing was started; give the path of one.',
			'session: cli mcp starts claude in ios: not started (no-folder): No folder called ios is known on h. Nothing was started; give its path.',
		]);
	});

	it('is a path from the home folder to a client that sends no startId, as before', async () => {
		const w = world();
		w.terms.push(at('t1', '/w/code'));
		await w.starts().start({ cwd: 'code' });
		expect(w.terms.at(-1)!.cwd).toBe(join(w.home, 'code'));
	});
});

describe('term.start: asked for twice', () => {
	it('answers the first terminal, at once, later, and after a host restart', async () => {
		const w = world();
		const { post, settle, start } = w.starts();
		let go = (): void => {};
		w.o.runWaits = () => new Promise<void>((r) => (go = r));
		const ask = { startId: 's1', prompt: 'set it up' };
		const one = post(ask);
		const two = post(ask);
		await settle();
		go();
		await settle();
		expect(one()).toMatchObject({ t: 'term.started', addr: 't1', message: { promptId: 's1', state: 'handed-over' } });
		expect(two()).toMatchObject({ t: 'term.started', addr: 't1', again: true });
		w.o.runWaits = null;
		expect(await start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true });
		expect(await w.starts().start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true });
		expect(w.terms).toHaveLength(1);
	});

	it('finds the terminal of a start whose host stopped before hc answered', async () => {
		const w = world();
		const first = w.starts();
		w.o.runWaits = () => new Promise<never>(() => {});
		first.post({ startId: 's1', prompt: 'set it up' });
		await first.settle();
		expect(w.terms).toHaveLength(1);
		w.o.runWaits = null;
		expect(await w.starts().start({ startId: 's1', prompt: 'set it up' })).toMatchObject({ addr: 't1', again: true, message: { state: 'handed-over' } });
		expect(w.terms).toHaveLength(1);
	});

	it('refuses the id for another start', async () => {
		const w = world();
		const { start } = w.starts();
		await start({ startId: 's1', prompt: 'one' });
		expect(await start({ startId: 's1', prompt: 'two' })).toMatchObject({ t: 'error', code: 'prompt-id-used' });
		expect(await start({ startId: 's1', prompt: 'one', agent: 'codex' })).toMatchObject({ t: 'error', code: 'prompt-id-used' });
		expect(w.terms).toHaveLength(1);
	});

	it('refuses the id of a start under way for another, and of a prompt', async () => {
		const w = world();
		w.terms.push(claude('idle') as unknown as Term);
		const { h, c, start } = w.host();
		await c.send('p1', 'deploy');
		const used = { t: 'error', code: 'prompt-id-used', message: 'This startId was used for another start or prompt.' };
		expect(await start({ startId: 'p1', prompt: 'something else' })).toMatchObject(used);
		expect(await start({ startId: 'p1' })).toMatchObject(used);
		w.o.runWaits = () => new Promise<never>(() => {});
		const ask = { t: 'term.start', cwd: join(w.home, 'code/demo'), agent: 'claude', startId: 's1' };
		c.post({ ...ask, prompt: 'one' });
		const other = c.post({ ...ask, prompt: 'two' });
		await h.settle();
		expect(other()).toMatchObject(used);
		expect(w.terms).toHaveLength(2);
	});

	it('refuses the id by the terminal’s own label when the host has no note of the start', async () => {
		const w = world();
		await w.starts().start({ startId: 's1', prompt: 'one' });
		rmSync(join(w.dir, LEDGER_FILE));
		const { start } = w.starts();
		expect(await start({ startId: 's1', prompt: 'two' })).toMatchObject({ t: 'error', code: 'prompt-id-used', message: 'This startId was used for another start.' });
		expect(await start({ startId: 's1', prompt: 'one' })).toMatchObject({ addr: 't1', again: true, state: 'running', message: { state: 'handed-over' } });
		expect(w.terms).toHaveLength(1);
	});
});

describe('term.start: a host that stops in the middle, and the same start asked for again', () => {
	const ask = { startId: 's1', prompt: 'set it up' };
	const note = (w: ReturnType<typeof world>) => (existsSync(join(w.dir, LEDGER_FILE)) ? (JSON.parse(readFileSync(join(w.dir, LEDGER_FILE), 'utf8')) as { starts: Array<{ addr?: string }> }).starts : []);
	const stopped = (w: ReturnType<typeof world>) => {
		const first = w.starts();
		first.post(ask);
		return first;
	};

	it('before the start was noted, or gives up, starts it', async () => {
		const w = world();
		w.o.listFails = new Error('hc is busy');
		expect(await w.starts().start(ask)).toMatchObject({ t: 'error', code: 'unavailable', message: 'hc is busy' });
		expect(note(w)).toEqual([]);
		w.o.listFails = null;
		expect(await w.starts().start(ask)).toMatchObject({ t: 'term.started', addr: 't1' });
	});

	it('after it was noted, though hc never got it, does not know, and starts none', async () => {
		const w = world();
		w.o.neverRuns = true;
		await stopped(w).settle();
		expect(note(w)).toEqual([{ startId: 's1', what: expect.any(String), at: expect.any(String) }]);
		w.o.neverRuns = false;
		const { start, logs } = w.starts();
		expect(await start(ask)).toMatchObject({
			t: 'error', code: 'start-unknown',
			message: 'An earlier try was not answered, and hc does not list its terminal. It may have started; nothing more was done. The same startId finds it once hc lists it, and never starts another.',
		});
		expect(logs.at(-1)).toMatch(/^session: cli mcp starts claude in \S+, 9 characters, "set it up": may have started: An earlier try/);
		w.o.listFails = new Error('hc is busy.');
		expect(await start(ask)).toMatchObject({ code: 'start-unknown', message: expect.stringMatching(/^hc is busy\. It may have started; nothing more/) });
		expect(w.terms).toHaveLength(0);
	});

	it('after hc gave the terminal, before the message was noted, finds it and says so', async () => {
		const w = world();
		stopped(w);
		for (let i = 0; !note(w)[0]?.addr && i < 1000; i++) await Promise.resolve();
		expect(note(w)).toMatchObject([{ addr: 't1' }]);
		expect(JSON.parse(readFileSync(join(w.dir, LEDGER_FILE), 'utf8'))).toMatchObject({ sent: [] });
		const next = w.starts();
		expect(await next.start(ask)).toMatchObject({ addr: 't1', again: true, state: 'running', message: { promptId: 's1', state: 'handed-over' } });
		expect(next.logs.at(-1)).toMatch(/"set it up": already t1, message s1 handed-over$/);
		w.o.listFails = new Error('hc is busy');
		expect(await w.starts().start(ask)).toMatchObject({ addr: 't1', again: true, state: 'running' });
		expect(w.terms).toHaveLength(1);
	});
});

describe('term.start: one that may have started', () => {
	const lost = (message = 'lost the line to mac during the call') => Object.assign(new Error(message), { kind: 'unavailable', hint: 'it may have happened there; check, then retry' });

	it('says so, starts no other while hc does not list it, and finds it once it does', async () => {
		const w = world();
		const { start } = w.starts();
		const ask = { machine: 'mac', startId: 's1', prompt: 'set it up' };
		Object.assign(w.o, { runFails: lost(), slow: true });
		expect(await start(ask)).toMatchObject({ t: 'error', code: 'start-unknown', message: expect.stringContaining('may have started') });
		w.o.runFails = null;
		expect(await start(ask)).toMatchObject({ t: 'error', code: 'start-unknown', message: expect.stringContaining('nothing more was done') });
		expect(await w.starts().start(ask)).toMatchObject({ code: 'start-unknown' });
		expect(await start({ ...ask, prompt: 'something else' })).toMatchObject({ code: 'prompt-id-used' });
		expect(w.terms.map((t) => t.address)).toEqual(['mac/t1']);
		w.o.slow = false;
		expect(await w.starts().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true, state: 'running', message: { promptId: 's1', state: 'handed-over' } });
		expect(w.terms).toHaveLength(1);
	});

	it('is not said of one hc answered, though its machine is slow to list it later', async () => {
		const w = world();
		const ask = { machine: 'mac', startId: 's1', prompt: 'set it up' };
		await w.starts().start(ask);
		w.o.slow = true;
		expect(await w.starts().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true });
		w.terms[0]!.state = 'finished';
		expect(await w.starts().start(ask)).toMatchObject({ t: 'term.started', addr: 'mac/t1', again: true, state: 'unknown' });
		expect(w.terms).toHaveLength(1);
	});

	it('is not said when hc’s error proves nothing started: the same startId then starts it', async () => {
		const w = world();
		const { start } = w.starts();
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
		expect(await w.starts().start(ask)).toMatchObject({ code: 'start-unknown' });
		Object.assign(w.o, { runs: true, runFails: null });
		expect(await w.starts().start(ask)).toMatchObject({ code: 'start-unknown' });
		expect(w.terms).toHaveLength(0);
	});

	it('is not begun when it cannot be written down that it was', async () => {
		const w = world();
		const { start } = w.starts();
		mkdirSync(join(w.dir, LEDGER_FILE));
		for (const agent of ['claude', 'codex']) expect(await start({ agent, startId: `s-${agent}`, prompt: 'x' })).toMatchObject({ t: 'error', code: 'unavailable', message: expect.stringContaining('nothing was started') });
		expect(w.terms).toHaveLength(0);
	});

	it('is said of its message too, over the wire', async () => {
		const w = world();
		const { start, c } = w.host();
		Object.assign(w.o, { runFails: lost(), slow: true });
		expect(await start({ machine: 'mac', startId: 's1', prompt: 'set it up' })).toMatchObject({ t: 'error', code: 'start-unknown', message: expect.stringContaining('may have started') });
		expect(c.error(await c.receipt('s1'))).toBe('start-unknown');
	});

	it('is said when hc gave a terminal and what came after failed', async () => {
		const w = world();
		const fails = { isAnother: () => false, send: () => Promise.reject(new Error('no session')) } as never;
		const ask = { agent: 'codex', prompt: 'x', startId: 's1' };
		expect(await w.starts({ firstMessages: fails }).start(ask)).toMatchObject({ code: 'start-unknown', message: expect.stringMatching(/^no session\. It may have started/) });
		expect(await w.starts({ firstMessages: fails }).start(ask)).toMatchObject({ code: 'unavailable', message: 'no session' });
		expect(await w.starts().start(ask)).toMatchObject({ addr: 't1', again: true });
	});

	it('is the old error to a client that sends no startId', async () => {
		const w = world();
		w.o.runFails = lost();
		expect(await w.starts().start()).toMatchObject({ t: 'error', code: 'unavailable', message: 'lost the line to mac during the call' });
	});
});

describe('term.start: an agent that ends', () => {
	it('is looked for a second and a half, or until it reports or ends, and only with a startId', async () => {
		const w = world();
		const { clock, herdr, post } = w.starts();
		const ask = (startId?: string) => post(startId ? { startId } : {});
		const wait = async (ms: number) => {
			clock.advance(ms);
			await micro(200);
		};
		const plain = ask();
		await wait(0);
		expect(plain()).toMatchObject({ addr: 't1' });
		expect(plain().state).toBeUndefined();
		const quiet = ask('s1');
		await wait(0);
		await wait(1499);
		expect(quiet()).toBeUndefined();
		await wait(1);
		expect(quiet()).toMatchObject({ addr: 't2', state: 'running' });
		const reports = ask('s2');
		await wait(0);
		await wait(100);
		expect(reports()).toBeUndefined();
		herdr.apply({ kind: 'event', event: { seq: 0, type: 'status', terminal: 't3', data: { status: { app: 'claude-code', state: 'idle' } } } as never });
		await wait(0);
		expect(reports()).toMatchObject({ addr: 't3', state: 'running' });
		const ends = ask('s3');
		await wait(0);
		await wait(1400);
		herdr.apply({ kind: 'event', event: { seq: 0, type: 'finished', terminal: 't4', data: {} } });
		await wait(0);
		expect(ends()).toMatchObject({ addr: 't4', state: 'ended' });
	});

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

	it('once its server has ended with nothing said to it is found again as ended, and none is started', async () => {
		const w = world();
		w.o.refuseConnects = Infinity;
		const ask = { agent: 'codex', prompt: 'write the tests', startId: 's1' };
		const first = w.host();
		first.c.post({ t: 'term.start', cwd: join(w.home, 'code/demo'), ...ask });
		await first.h.settle();
		w.terms[0]!.state = 'finished';
		expect(await w.host().start(ask)).toMatchObject({ addr: 't1', again: true, state: 'ended', message: { state: 'not-sent' } });
		expect(w.terms).toHaveLength(1);
	});

	it('that never confirms its thread was not started, and the same startId starts another', async () => {
		const w = world();
		w.o.threadFails = true;
		const { start, h } = w.host();
		const ask = { agent: 'codex', prompt: 'write the tests', startId: 's1' };
		expect(await start(ask)).toMatchObject({ t: 'error', code: 'unavailable', message: 'Codex did not confirm the new thread. Nothing was started.' });
		expect(h.logs.at(-1)).toContain('"write the tests": not started (unavailable): Codex did not confirm the new thread.');
		expect(w.terms.map((t) => t.state)).toEqual(['finished']);
		w.o.threadFails = false;
		const again = await w.host().start(ask);
		expect(again).toMatchObject({ t: 'term.started', message: { state: 'handed-over' } });
		expect(again.again).toBeUndefined();
		expect(w.terms.map((t) => t.state)).toEqual(['finished', 'live', 'live']);
	});

	it('runs without asking for permission only for the origin the host’s own setting names', async () => {
		const w = world();
		const { start, h } = w.host({ permissions: (origin) => (origin === 'mcp' ? 'skip' : undefined) });
		await start({ origin: 'mcp', prompt: 'x' });
		await start({ prompt: 'x' });
		// Asking for it over the wire changes nothing: there is no such field.
		await start({ prompt: 'x', permissions: 'skip' });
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

	it('starts them in the agent’s own automatic mode when the setting says so', async () => {
		const w = world();
		const { start } = w.host({ permissions: () => 'auto' });
		await start({ origin: 'mcp', prompt: 'x' });
		await start({ origin: 'mcp', agent: 'codex-plain' });
		expect(w.terms[0]!.argv).toEqual(['claude', '--permission-mode=auto', '--', 'x']);
		expect(w.terms[1]!.argv).toEqual(['codex', '-c', 'approval_policy=on-request', '-c', 'approvals_reviewer=auto_review']);
		await start({ origin: 'mcp', agent: 'codex', prompt: 'y' });
		expect(w.codex.find((x) => x.method === 'thread/start')!.params).toEqual({ cwd: join(w.home, 'code/demo'), approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' });
		// Started under `skip`, and the setting is `auto` when its first message comes: the one that lets less through.
		const v = world();
		await v.host({ permissions: () => 'skip' }).start({ origin: 'mcp', agent: 'codex' });
		await v.host({ permissions: () => 'auto' }).c.send('p1', 'x', { addr: 't1' });
		expect(v.codex.find((x) => x.method === 'thread/start')!.params).toMatchObject({ approvalsReviewer: 'auto_review' });
	});

	it('follows the setting at its first message, not the one it was started under', async () => {
		const w = world();
		await w.host({ permissions: () => 'skip' }).start({ origin: 'mcp', agent: 'codex' });
		expect(w.terms[0]!.labels).toMatchObject({ 'gjetr.codex.permissions': 'skip' });
		await w.host({ permissions: () => undefined }).c.send('p1', 'x', { addr: 't1' });
		expect(w.codex.find((x) => x.method === 'thread/start')!.params).toEqual({ cwd: join(w.home, 'code/demo') });
	});

	it('starts without asking for permission only when its binding says so', () => {
		const base = { address: 't1', name: null, argv: [], cwd: '/w', state: 'live', status: null, labels: { 'gjetr.codex': 'b', 'gjetr.codex.role': 'server', 'gjetr.codex.sock': '/s', 'gjetr.codex.bin': '/c' } };
		const read = (labels: Record<string, string>) => readBindings([{ ...base, labels: { ...base.labels, ...labels } } as never]).get('b')!.options;
		expect(read({})).toEqual({});
		expect(read({ 'gjetr.codex.permissions': 'skip' })).toEqual({ permissions: 'skip' });
	});
});
