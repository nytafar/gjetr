import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VoiceEvent } from '@gjetr-live/engine';
import { describe, expect, it } from 'vitest';
import { connectAppServer } from '../src/index.ts';
import { codexRealtimeProvider, decodeRealtime, encodeStart } from '../src/realtime/index.ts';
import { fakeAppServer, type FakeCodexOptions } from '../src/testing/fakeCodex.ts';

const realClock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const REQ = { callId: 'call-1', lineId: 'cos', instructions: 'VOICE', seed: [{ role: 'user' as const, text: 'hei' }], media: { kind: 'webrtc' as const, sdp: 'v=0 offer' } };

async function setup(opts: FakeCodexOptions = {}) {
	const fake = fakeAppServer(opts);
	const as = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock: realClock });
	const provider = codexRealtimeProvider({ appServer: () => as, scratchDir: '/tmp/scratch', clock: realClock, answerTimeoutMs: 300 });
	return { fake, as, provider };
}

describe('dialect', () => {
	it('encodes the mediated start params', () => {
		expect(encodeStart('t1', REQ)).toEqual({
			threadId: 't1', version: 'v3', outputModality: 'audio', transport: { type: 'webrtc', sdp: 'v=0 offer' },
			prompt: 'VOICE', includeStartupContext: false, initialItems: [{ role: 'developer', text: 'VOICE' }, { role: 'user', text: 'hei' }],
			clientManagedHandoffs: true, delegationAckFiller: false, realtimeStartInstructions: 'Do no work. Reply only: [FINAL]', voiceSessionId: 'call-1',
		});
	});

	it('sends the instructions as the first initial item even without a seed', () => {
		expect(encodeStart('t1', { ...REQ, seed: [] }).initialItems).toEqual([{ role: 'developer', text: 'VOICE' }]);
	});

	for (const [file, threadField] of [['s2v3-webrtc-call.jsonl', 'threadId'], ['s4-mediated.jsonl', 'threadId']] as const) {
		it(`replays ${file} without duplicated lines`, () => {
			const frames = readFileSync(join(import.meta.dirname, '../../../fixtures/codex-0.174', file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
			const start = frames.find((f) => f.msg?.method === 'thread/realtime/started');
			const tid = start.msg.params[threadField];
			const decode = decodeRealtime(tid);
			const events: VoiceEvent[] = [];
			for (const f of frames) if (f.dir === 'in' && f.msg?.method) events.push(...decode(f.msg.method, f.msg.params, null));
			const finals = events.filter((e) => e.type === 'transcript' && e.final).map((e) => e.type === 'transcript' && `${e.role}: ${e.text}`);
			const handoffs = events.filter((e) => e.type === 'handoff');
			expect(new Set(finals).size).toBeGreaterThan(0);
			expect(finals).toMatchSnapshot();
			expect(handoffs.length).toBeGreaterThan(0);
			expect(events.at(-1)).toEqual({ type: 'closed', reason: 'requested' });
		});
	}
});

describe('codexRealtimeProvider', () => {
	it('opens a locked ephemeral voice thread and returns the SDP answer', async () => {
		const { fake, provider } = await setup({ answerSdp: 'v=0 the-answer' });
		const s = await provider.open(REQ, new AbortController().signal);
		expect(s.media).toEqual({ kind: 'webrtc', sdp: 'v=0 the-answer' });
		const ts = fake.core.calls('thread/start')[0]!.params;
		expect(ts).toMatchObject({ ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never', config: { mcp_servers: { 'example-server': { enabled: false } } } });
		expect(fake.core.calls('thread/realtime/start')[0]!.params).toMatchObject({ clientManagedHandoffs: true, version: 'v3', prompt: 'VOICE' });
	});

	it('emits transcripts and handoffs, interrupts the voice turn, speaks and closes', async () => {
		const { fake, provider } = await setup();
		const s = await provider.open(REQ, new AbortController().signal);
		const evs: VoiceEvent[] = [];
		s.onEvent((e) => evs.push(e));
		fake.core.pushUser('Tell filene');
		fake.core.pushHandoff('h-1', 'Tell filene');
		await wait();
		expect(evs).toEqual([
			{ type: 'transcript', role: 'user', text: 'Tell filene', final: false, itemId: 'u1' },
			{ type: 'transcript', role: 'user', text: 'Tell filene', final: true, itemId: 'u1' },
			{ type: 'handoff', id: 'h-1', text: 'Tell filene' },
		]);
		expect(fake.core.calls('turn/interrupt')).toHaveLength(1);
		await s.say('There are three files.');
		await wait();
		expect(evs.filter((e) => e.type === 'transcript' && e.role === 'assistant' && e.final).length).toBe(1);
		await s.close();
		expect(evs.at(-1)).toEqual({ type: 'closed', reason: 'requested' });
		expect(fake.core.calls('thread/realtime/stop')).toHaveLength(1);
	});

	it('maps open failures to codes', async () => {
		for (const [mode, code] of [['not-logged-in', 'not-logged-in'], ['error', 'provider-unavailable'], ['silent', 'no-answer']] as const) {
			const { provider } = await setup({ mode });
			await expect(provider.open(REQ, new AbortController().signal)).rejects.toMatchObject({ code });
		}
	});

	it('refuses a second open while one is in progress', async () => {
		const { provider } = await setup({ mode: 'silent' });
		const first = provider.open(REQ, new AbortController().signal);
		await expect(provider.open({ ...REQ, callId: 'call-2' }, new AbortController().signal)).rejects.toMatchObject({ code: 'busy' });
		await expect(first).rejects.toMatchObject({ code: 'no-answer' });
	});

	it('reports a provider-side close', async () => {
		const { fake, provider } = await setup();
		const s = await provider.open(REQ, new AbortController().signal);
		const evs: VoiceEvent[] = [];
		s.onEvent((e) => evs.push(e));
		fake.core.pushClosed('transport_closed');
		await wait();
		expect(evs.at(-1)).toEqual({ type: 'closed', reason: 'provider', message: 'transport_closed' });
	});
});
