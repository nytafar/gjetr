import type { DelegationEvent } from '@gjetr-live/engine';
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
		expect(await hcSessionTargets({ hc }).list()).toEqual([
			{ id: 'hc:t1', kind: 'session', title: 'gjetr', subtitle: 'gjetr / review', state: 'idle', unheard: 0 },
			{ id: 'hc:asher/t3', kind: 'session', title: 'app', subtitle: 'asher', state: 'working', unheard: 0 },
		]);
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
