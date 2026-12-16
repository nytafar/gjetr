import { NotATerminal, type DelegationEvent } from '@gjetr-live/engine';
import { HerdrState } from '@gjetr-live/herdr';
import { fakeClock } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { COS_LABEL, MANAGED, workspaceLineIdOf, hcSessionTargets, lastAssistantText, lineIdOf, type HcCli, type HcSendResult } from '../src/index.ts';

const claudeTranscript = [
	JSON.stringify({ type: 'user', message: { role: 'user', content: 'question' } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Looking at it.' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', name: 'Bash' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'The tests are green.' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'No errors.' }] } }),
	'{half a line',
].join('\n');

const SESSION = { 'obsidian-herdr.session': JSON.stringify({ transcript: '/t.jsonl' }) };
/** A Terminal record as hc's events.subscribe has it. */
const rec = (address: string, app: string | null, extra: Record<string, unknown> = {}) => ({
	address, argv: [app === 'claude-code' ? 'claude' : (app ?? 'bash')], cwd: '/home/x', state: 'live', labels: { ...SESSION }, turn: 0, title: '',
	status: app ? { state: 'idle', app } : null, reported: !!app, ...extra,
});
const state0 = () => {
	const s = new HerdrState();
	s.apply({ kind: 'snapshot', seq: 1, terminals: [
		rec('t1', 'claude-code', { name: 'gjetr', cwd: '/home/x/gjetr', labels: { ...SESSION, where: 'gjetr / review' }, status: { state: 'done', app: 'claude-code' }, turn: 2 }),
		rec('t2', null),
		rec('server/t3', 'codex', { cwd: '/srv/app', status: { state: 'working', app: 'codex' } }),
	] });
	return s;
};
const setStatus = (s: HerdrState, addr: string, seq: number, status: string, extra: Record<string, unknown> = {}) =>
	s.apply({ kind: 'event', event: { seq, type: 'status', terminal: addr, data: { status: { state: status, app: 'claude-code' }, reported: true, ...extra } } });

function fakeHc(over: Partial<HcCli> & { sendResult?: HcSendResult } = {}) {
	const calls: string[] = [];
	const hc: HcCli = {
		send: async (addr, text) => {
			calls.push(`send ${addr} ${text.split('\n')[0]}`);
			return over.sendResult ?? { started: true, status: 'idle', wait: { status: 'done' } };
		},
		wait: async (addr) => {
			calls.push(`wait ${addr}`);
			return { status: 'done' };
		},
		screen: async () => 'line 1\nline 2\n',
		readFile: async (machine, path) => {
			calls.push(`read ${machine ?? 'local'} ${path}`);
			return claudeTranscript;
		},
		interrupt: async (addr) => void calls.push(`interrupt ${addr}`),
		...over,
	};
	return { hc, calls };
}
const collect = async (it: AsyncIterable<DelegationEvent>) => {
	const out: DelegationEvent[] = [];
	for await (const e of it) out.push(e);
	return out;
};

describe('lastAssistantText', () => {
	it('returns the last Claude message, its text blocks merged', () => {
		expect(lastAssistantText(claudeTranscript)).toBe('The tests are green.\nNo errors.');
	});
	it('reads Codex rollouts', () => {
		const rollout = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } });
		expect(lastAssistantText(rollout)).toBe('Done.');
	});
	it('is null without an answer', () => expect(lastAssistantText('')).toBeNull());
	it('counts only answers after the request', () => {
		const t = claudeTranscript + '\n' + JSON.stringify({ type: 'user', message: { content: 'The user said: "new question"' } });
		expect(lastAssistantText(t, 'new question')).toBeNull();
		expect(lastAssistantText(t + '\n' + JSON.stringify({ type: 'assistant', message: { id: 'm9', content: [{ type: 'text', text: 'New answer.' }] } }), 'new question')).toBe('New answer.');
	});
});

describe('hcSessionTargets', () => {
	describe('a managed Codex is one line, its server\'s', () => {
		const srv = (extra: Record<string, string> = {}) => rec('t5', null, { name: 'gjetr-codex-b1', cwd: '/home/x/app', labels: { [MANAGED.id]: 'b1', [MANAGED.role]: 'server', [MANAGED.name]: 'app-voice', ...extra } });
		const tui = (labels: Record<string, string>) => rec('t6', 'codex', { name: 'app', cwd: '/home/x/app', labels: { [MANAGED.id]: 'b1', [MANAGED.role]: 'tui', ...labels }, status: { state: 'working', app: 'codex' } });
		const world = (...terms: unknown[]) => {
			const s = new HerdrState();
			s.apply({ kind: 'snapshot', seq: 1, terminals: terms as never });
			return s;
		};
		const lines = async (s: HerdrState) => (await hcSessionTargets({ hc: fakeHc().hc, state: s, clock: fakeClock(0), machine: 'desktop' }).list()).map((l) => `${l.id} ${l.title} ${l.agent} ${l.state}`);

		it('while it is empty, its server is a Codex line you can call', async () => {
			expect(await lines(world(srv()))).toEqual(['hc:t5 app-voice codex idle']);
		});

		it('once its TUI exists, the same line shows the TUI', async () => {
			const s = world(srv(), tui({ [MANAGED.server]: 't5' }));
			expect(await lines(s)).toEqual(['hc:t5 app-voice codex working']);
			expect(lineIdOf(s.terminal('t6')!)).toBe('hc:t5');
		});

		it('in the workspace, the line belongs to the server only until the TUI exists', () => {
			const empty = world(srv());
			expect(workspaceLineIdOf(empty)(empty.terminal('t5')!)).toBe('hc:t5');
			const both = world(srv(), tui({ [MANAGED.server]: 't5' }));
			expect(workspaceLineIdOf(both)(both.terminal('t5')!)).toBeNull();
			expect(workspaceLineIdOf(both)(both.terminal('t6')!)).toBe('hc:t5');
		});

		it('without a given name, the line is called by its folder', async () => {
			const s = world(rec('t5', null, { cwd: '/home/x/app', labels: { [MANAGED.id]: 'b1', [MANAGED.role]: 'server' } }), tui({ [MANAGED.server]: 't5' }));
			expect(await lines(s)).toEqual(['hc:t5 app codex working']);
		});

		it('a TUI from before the server label keeps its own line', async () => {
			expect(await lines(world(srv(), tui({})))).toEqual(['hc:t6 app codex working']);
		});

		it("text for the line goes to the TUI; with no TUI yet, it fails and says why", async () => {
			const { hc, calls } = fakeHc();
			const s = world(srv(), tui({ [MANAGED.server]: 't5' }));
			await collect(hcSessionTargets({ hc, state: s }).delegate('hc:t5', { id: 'd1', text: 'hi' }));
			expect(calls[0]).toMatch(/^send t6 /);
			const empty = await collect(hcSessionTargets({ hc: fakeHc().hc, state: world(srv()) }).delegate('hc:t5', { id: 'd2', text: 'hi' }));
			expect(empty).toEqual([{ type: 'failed', message: expect.stringContaining('no terminal yet') }]);
		});
	});

	it("leaves out a Chief of Staff's own terminals: they are the CoS line", async () => {
		const s = state0();
		s.apply({ kind: 'event', event: { seq: 2, type: 'labels', terminal: 't1', data: { labels: { ...SESSION, [COS_LABEL]: '/home/x/cos' } } } });
		const ids = (await hcSessionTargets({ hc: fakeHc().hc, state: s, clock: fakeClock(0), machine: 'desktop' }).list()).map((l) => l.id);
		expect(ids).not.toContain('hc:t1');
		expect(ids).toContain('hc:server/t3');
	});
	it('lists live agent terminals from HerdrState as session lines', async () => {
		const { hc } = fakeHc();
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		expect(await hcSessionTargets({ hc, state: state0(), clock, machine: 'desktop' }).list()).toEqual([
			{
				id: 'hc:t1', kind: 'session', title: 'gjetr', subtitle: 'gjetr / review', state: 'idle', unheard: 0,
				machine: 'desktop', activity: 'done', agent: 'claude-code', where: 'gjetr / review', cwd: '/home/x/gjetr', changedAt: '2026-12-12T10:00:00.000Z',
			},
			{
				id: 'hc:server/t3', kind: 'session', title: 'app', subtitle: 'server', state: 'working', unheard: 0,
				machine: 'server', activity: 'working', agent: 'codex', cwd: '/srv/app', changedAt: '2026-12-12T10:00:00.000Z',
			},
		]);
		expect(lineIdOf({ address: 't2', state: 'live', status: null, argv: ['bash'] })).toBeNull();
	});

	it('activity is HerdrState attention: done until herdr.seen reaches the turn, blocked and error are waiting', async () => {
		const s = state0();
		const { hc } = fakeHc();
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const targets = hcSessionTargets({ hc, state: s, clock });
		const one = async () => (await targets.list())[0]!;
		expect((await one()).activity).toBe('done');
		s.apply({ kind: 'event', event: { seq: 2, type: 'labels', terminal: 't1', data: { labels: { ...SESSION, 'herdr.seen': '2' } } } });
		expect((await one()).activity).toBe('idle');
		const seen: string[] = [];
		let seq = 3;
		for (const st of ['working', 'idle', 'blocked', 'error', 'something-new']) {
			setStatus(s, 't1', seq++, st);
			seen.push((await one()).activity!);
		}
		expect(seen).toEqual(['working', 'idle', 'waiting', 'waiting', 'idle']);
		s.apply({ kind: 'event', event: { seq: seq++, type: 'turn', terminal: 't1', data: { turn: 3, state: 'something-new' } } });
		expect((await one()).activity).toBe('done');
	});

	it('changedAt is hc status_ms when there is one, else kept until the activity changes', async () => {
		const s = state0();
		const { hc } = fakeHc();
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const targets = hcSessionTargets({ hc, state: s, clock });
		const one = async () => (await targets.list())[0]!;
		expect((await one()).changedAt).toBe('2026-12-12T10:00:00.000Z');
		clock.advance(1000);
		expect((await one()).changedAt).toBe('2026-12-12T10:00:00.000Z');
		setStatus(s, 't1', 2, 'working', { status_ms: Date.parse('2026-12-12T09:30:00Z') });
		expect((await one()).changedAt).toBe('2026-12-12T09:30:00.000Z');
	});

	it('a session that refused a send as blocked is waiting until hc shows it moved on', async () => {
		const s = state0();
		const { hc } = fakeHc({ sendResult: { started: false, status: 'blocked' } });
		const targets = hcSessionTargets({ hc, state: s });
		expect((await targets.list())[0]!.activity).toBe('done');
		await collect(targets.delegate('hc:t1', { id: 'd', text: 'x' }));
		expect((await targets.list())[0]!.activity).toBe('waiting');
		expect((await targets.list())[0]!.activity).toBe('waiting');
		setStatus(s, 't1', 2, 'working');
		expect((await targets.list())[0]!.activity).toBe('working');
	});

	it('watch: every HerdrState change is a change', () => {
		const s = state0();
		const targets = hcSessionTargets({ hc: fakeHc().hc, state: s });
		let changes = 0;
		const stop = targets.watch!(() => changes++);
		setStatus(s, 't1', 2, 'working');
		s.apply({ kind: 'event', event: { seq: 1, type: 'turn', terminal: 't1', data: { turn: 9 } } }); // stale: no change
		expect(changes).toBe(1);
		stop();
		setStatus(s, 't1', 3, 'idle');
		expect(changes).toBe(1);
	});
	it('reads a terminal: hc read with history lines, escape sequences stripped', async () => {
		const reads: string[] = [];
		const { hc } = fakeHc({ screen: async (addr, lines) => (reads.push(`${addr} ${lines}`), '\x1b[1mfet\x1b[0m tekst\x1b]0;tittel\x07\r\nneste\n') });
		const targets = hcSessionTargets({ hc, state: state0() });
		expect(await targets.read!('hc:server/t3', 200)).toBe('fet tekst\nneste\n');
		expect(reads).toEqual(['server/t3 200']);
		await expect(targets.read!('cos', 200)).rejects.toBeInstanceOf(NotATerminal);
	});

	it('sends when idle, waits, and answers from the transcript', async () => {
		const { hc, calls } = fakeHc();
		const evs = await collect(hcSessionTargets({ hc, state: state0() }).delegate('hc:t1', { id: 'd1', text: 'run the tests' }));
		expect(evs).toEqual([{ type: 'accepted' }, { type: 'result', text: 'The tests are green.\nNo errors.', status: 'ok', final: true }]);
		expect(calls).toEqual(['send t1 The user said by voice (transcribed, may contain errors): "run the tests"', 'read local /t.jsonl']);
	});

	it('reads a remote transcript on its machine and follows a long turn', async () => {
		const { hc, calls } = fakeHc({ sendResult: { started: true, wait: { status: 'working', reason: 'timeout' } } });
		const evs = await collect(hcSessionTargets({ hc, state: state0() }).delegate('hc:server/t3', { id: 'd1', text: 'x' }));
		expect(evs.map((e) => e.type)).toEqual(['accepted', 'progress', 'result']);
		expect(calls).toContain('wait server/t3');
		expect(calls).toContain('read server /t.jsonl');
	});

	it('refuses a busy session and reports a blocked one', async () => {
		let { hc } = fakeHc({ sendResult: { started: false, status: 'working' } });
		expect(await collect(hcSessionTargets({ hc, state: state0() }).delegate('hc:t1', { id: 'd', text: 'x' }))).toEqual([{ type: 'failed', message: 'The session is busy' }]);
		({ hc } = fakeHc({ sendResult: { started: false, status: 'blocked' } }));
		expect(await collect(hcSessionTargets({ hc, state: state0() }).delegate('hc:t1', { id: 'd', text: 'x' }))).toEqual([{ type: 'result', text: 'The session is waiting for your choice in the terminal.', status: 'question', final: true }]);
		({ hc } = fakeHc({ sendResult: { started: true, wait: { status: 'blocked' } } }));
		expect((await collect(hcSessionTargets({ hc, state: state0() }).delegate('hc:t1', { id: 'd', text: 'x' }))).at(-1)).toMatchObject({ status: 'question' });
	});

	it('falls back to the screen, marked, without a transcript', async () => {
		const { hc } = fakeHc();
		const s = state0();
		s.apply({ kind: 'event', event: { seq: 2, type: 'labels', terminal: 't1', data: { labels: {} } } });
		const evs = await collect(hcSessionTargets({ hc, state: s }).delegate('hc:t1', { id: 'd', text: 'x' }));
		expect(evs.at(-1)).toEqual({ type: 'result', text: 'From the screen:\n---\nline 1\nline 2', status: 'ok', final: true });
	});

	it('cancel interrupts the terminal', async () => {
		const { hc, calls } = fakeHc();
		await hcSessionTargets({ hc, state: state0() }).cancel('hc:server/t3', 'd');
		expect(calls).toEqual(['interrupt server/t3']);
	});
});
