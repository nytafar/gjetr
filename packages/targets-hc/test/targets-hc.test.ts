import { NotATerminal, type DelegationEvent } from '@gjetr-live/engine';
import { fakeClock } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { hcSessionTargets, lastAssistantText, type HcCli, type HcSendResult } from '../src/index.ts';

const claudeTranscript = [
	JSON.stringify({ type: 'user', message: { role: 'user', content: 'spørsmål' } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Ser på det.' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', name: 'Bash' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'Testene er grønne.' }] } }),
	JSON.stringify({ type: 'assistant', message: { id: 'm3', content: [{ type: 'text', text: 'Ingen feil.' }] } }),
	'{half a line',
].join('\n');

function fakeHc(over: Partial<HcCli> & { sendResult?: HcSendResult } = {}) {
	const calls: string[] = [];
	const hc: HcCli = {
		ls: async () => [
			{ address: 't1', agent: 'claude-code', name: 'gjetr', cwd: '/home/x/gjetr', where: 'gjetr / review', state: 'live', status: 'done' },
			{ address: 't2', agent: 'bash', cwd: '/home/x', state: 'live' },
			{ address: 't3', machine: 'asher', agent: 'codex', cwd: '/srv/app', state: 'live', status: 'working' },
		],
		labels: async () => ({ 'obsidian-herdr.session': JSON.stringify({ transcript: '/t.jsonl' }) }),
		send: async (addr, text) => {
			calls.push(`send ${addr} ${text.split('\n')[0]}`);
			return over.sendResult ?? { started: true, status: 'idle', wait: { status: 'done' } };
		},
		wait: async (addr) => {
			calls.push(`wait ${addr}`);
			return { status: 'done' };
		},
		screen: async () => 'linje 1\nlinje 2\n',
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
		expect(lastAssistantText(claudeTranscript)).toBe('Testene er grønne.\nIngen feil.');
	});
	it('reads Codex rollouts', () => {
		const rollout = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Ferdig.' }] } });
		expect(lastAssistantText(rollout)).toBe('Ferdig.');
	});
	it('is null without an answer', () => expect(lastAssistantText('')).toBeNull());
	it('counts only answers after the request', () => {
		const t = claudeTranscript + '\n' + JSON.stringify({ type: 'user', message: { content: 'Lasse sa: «nytt spørsmål»' } });
		expect(lastAssistantText(t, 'nytt spørsmål')).toBeNull();
		expect(lastAssistantText(t + '\n' + JSON.stringify({ type: 'assistant', message: { id: 'm9', content: [{ type: 'text', text: 'Nytt svar.' }] } }), 'nytt spørsmål')).toBe('Nytt svar.');
	});
});

describe('hcSessionTargets', () => {
	it('lists agent terminals as session lines', async () => {
		const { hc } = fakeHc();
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		expect(await hcSessionTargets({ hc, clock, machine: 'oma' }).list()).toEqual([
			{
				id: 'hc:t1', kind: 'session', title: 'gjetr', subtitle: 'gjetr / review', state: 'idle', unheard: 0,
				machine: 'oma', activity: 'done', agent: 'claude-code', where: 'gjetr / review', cwd: '/home/x/gjetr', changedAt: '2026-12-12T10:00:00.000Z',
			},
			{
				id: 'hc:asher/t3', kind: 'session', title: 'app', subtitle: 'asher', state: 'working', unheard: 0,
				machine: 'asher', activity: 'working', agent: 'codex', cwd: '/srv/app', changedAt: '2026-12-12T10:00:00.000Z',
			},
		]);
	});

	it('maps hc status to activity and keeps changedAt until the activity changes', async () => {
		let status = 'idle';
		const { hc } = fakeHc({ ls: async () => [{ address: 'asher/t9', agent: 'claude-code', cwd: '/a', state: 'live', status, turn: 1 }] });
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const targets = hcSessionTargets({ hc, clock, machine: 'oma' });
		const one = async () => (await targets.list())[0]!;
		expect(await one()).toMatchObject({ id: 'hc:asher/t9', machine: 'asher', activity: 'idle', changedAt: '2026-12-12T10:00:00.000Z' });
		clock.advance(1000);
		expect((await one()).changedAt).toBe('2026-12-12T10:00:00.000Z');
		const seen: Array<[string, string | undefined]> = [];
		for (const s of ['working', 'done', 'blocked', 'error', 'something-new']) {
			status = s;
			clock.advance(1000);
			const l = await one();
			seen.push([l.activity!, l.changedAt]);
		}
		expect(seen).toEqual([
			['working', '2026-12-12T10:00:02.000Z'],
			['done', '2026-12-12T10:00:03.000Z'],
			['waiting', '2026-12-12T10:00:04.000Z'],
			['done', '2026-12-12T10:00:05.000Z'],
			['idle', '2026-12-12T10:00:06.000Z'],
		]);
	});

	it('a session that refused a send as blocked is waiting until hc shows it moved on', async () => {
		let status = 'done';
		let turn = 4;
		const { hc } = fakeHc({
			ls: async () => [{ address: 't1', agent: 'claude-code', cwd: '/a', state: 'live', status, turn }],
			sendResult: { started: false, status: 'blocked' },
		});
		const targets = hcSessionTargets({ hc });
		expect((await targets.list())[0]!.activity).toBe('done');
		await collect(targets.delegate('hc:t1', { id: 'd', text: 'x' }));
		expect((await targets.list())[0]!.activity).toBe('waiting');
		expect((await targets.list())[0]!.activity).toBe('waiting');
		turn = 5;
		status = 'working';
		expect((await targets.list())[0]!.activity).toBe('working');
	});

	it('watch: every hc event is a change; changedAt comes from hc status_ms, so it survives host restarts', async () => {
		let status = 'working';
		let push: ((ts: Array<{ address: string; status_ms?: number | null }>) => void) | null = null;
		let stopped = false;
		const { hc } = fakeHc({
			ls: async () => [{ address: 'asher/t9', agent: 'claude-code', cwd: '/a', state: 'live', status }],
			events: (onFacts) => {
				push = onFacts;
				return () => void (stopped = true);
			},
		});
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const targets = hcSessionTargets({ hc, clock });
		let changes = 0;
		const stop = targets.watch!(() => changes++);
		push!([{ address: 'asher/t9', status_ms: Date.parse('2026-12-12T09:30:00Z') }, { address: 't1', status_ms: null }]);
		expect(changes).toBe(1);
		expect((await targets.list())[0]!.changedAt).toBe('2026-12-12T09:30:00.000Z');
		status = 'done';
		push!([{ address: 'asher/t9', status_ms: Date.parse('2026-12-12T09:59:00Z') }]);
		expect(changes).toBe(2);
		expect(await targets.list()).toMatchObject([{ activity: 'done', changedAt: '2026-12-12T09:59:00.000Z' }]);
		stop();
		expect(stopped).toBe(true);
	});

	it('watch: polls every 5 s when hc events ends or is missing, and tries events again later', async () => {
		let starts = 0;
		let end: ((reason: string) => void) | null = null;
		const { hc } = fakeHc({
			events: (_onFacts, onEnd) => {
				starts++;
				end = onEnd;
				return () => {};
			},
		});
		const clock = fakeClock(0);
		let changes = 0;
		const stop = hcSessionTargets({ hc, clock }).watch!(() => changes++);
		expect(starts).toBe(1);
		end!('hc events: exited 1');
		clock.advance(5000);
		expect(changes).toBe(1);
		clock.advance(10_000);
		expect(changes).toBe(3);
		clock.advance(15_000);
		expect(starts).toBe(2);
		stop();
		const before = changes;
		clock.advance(60_000);
		expect(changes).toBe(before);

		const { hc: noEvents } = fakeHc();
		let polled = 0;
		hcSessionTargets({ hc: noEvents, clock }).watch!(() => polled++);
		clock.advance(10_000);
		expect(polled).toBe(2);
	});

	it('reads a terminal: hc read with history lines, escape sequences stripped', async () => {
		const reads: string[] = [];
		const { hc } = fakeHc({ screen: async (addr, lines) => (reads.push(`${addr} ${lines}`), '\x1b[1mfet\x1b[0m tekst\x1b]0;tittel\x07\r\nneste\n') });
		const targets = hcSessionTargets({ hc });
		expect(await targets.read!('hc:asher/t3', 200)).toBe('fet tekst\nneste\n');
		expect(reads).toEqual(['asher/t3 200']);
		await expect(targets.read!('cos', 200)).rejects.toBeInstanceOf(NotATerminal);
	});

	it('sends when idle, waits, and answers from the transcript', async () => {
		const { hc, calls } = fakeHc();
		const evs = await collect(hcSessionTargets({ hc }).delegate('hc:t1', { id: 'd1', text: 'kjør testene' }));
		expect(evs).toEqual([{ type: 'accepted' }, { type: 'result', text: 'Testene er grønne.\nIngen feil.', status: 'ok', final: true }]);
		expect(calls).toEqual(['send t1 Lasse sa via tale (transkribert, kan ha feil): «kjør testene»', 'read local /t.jsonl']);
	});

	it('reads a remote transcript on its machine and follows a long turn', async () => {
		const { hc, calls } = fakeHc({ sendResult: { started: true, wait: { status: 'working', reason: 'timeout' } } });
		const evs = await collect(hcSessionTargets({ hc }).delegate('hc:asher/t3', { id: 'd1', text: 'x' }));
		expect(evs.map((e) => e.type)).toEqual(['accepted', 'progress', 'result']);
		expect(calls).toContain('wait asher/t3');
		expect(calls).toContain('read asher /t.jsonl');
	});

	it('refuses a busy session and reports a blocked one', async () => {
		let { hc } = fakeHc({ sendResult: { started: false, status: 'working' } });
		expect(await collect(hcSessionTargets({ hc }).delegate('hc:t1', { id: 'd', text: 'x' }))).toEqual([{ type: 'failed', message: 'Sesjonen er opptatt' }]);
		({ hc } = fakeHc({ sendResult: { started: false, status: 'blocked' } }));
		expect(await collect(hcSessionTargets({ hc }).delegate('hc:t1', { id: 'd', text: 'x' }))).toEqual([{ type: 'result', text: 'Sesjonen venter på et valg fra deg i terminalen.', status: 'question', final: true }]);
		({ hc } = fakeHc({ sendResult: { started: true, wait: { status: 'blocked' } } }));
		expect((await collect(hcSessionTargets({ hc }).delegate('hc:t1', { id: 'd', text: 'x' }))).at(-1)).toMatchObject({ status: 'question' });
	});

	it('falls back to the screen, marked, without a transcript', async () => {
		const { hc } = fakeHc({ labels: async () => ({}) });
		const evs = await collect(hcSessionTargets({ hc }).delegate('hc:t1', { id: 'd', text: 'x' }));
		expect(evs.at(-1)).toEqual({ type: 'result', text: 'Fra skjermen:\n---\nlinje 1\nlinje 2', status: 'ok', final: true });
	});

	it('cancel interrupts the terminal', async () => {
		const { hc, calls } = fakeHc();
		await hcSessionTargets({ hc }).cancel('hc:asher/t3', 'd');
		expect(calls).toEqual(['interrupt asher/t3']);
	});
});
