import type { DelegationEvent, VoiceEvent } from '@gjetr/engine';
import { describe, expect, it } from 'vitest';
import { LIVE_PROFILES, codexFusedProvider, connectAppServer, delegationInput, type LiveProfile } from '../src/index.ts';
import { fakeAppServer } from '../src/testing/fakeCodex.ts';

const realClock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };
const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const REQ = { callId: 'call-1', lineId: 'cos', instructions: 'ENGINE PROMPT', seed: [], media: { kind: 'webrtc' as const, sdp: 'v=0 offer' } };

async function setup(o: { instructions?: string | null; turnTimeoutMs?: number; profile?: LiveProfile } = {}) {
	const fake = fakeAppServer({ answerSdp: 'v=0 the-answer' });
	const as = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock: realClock });
	// The session's thread, made by its first message before any call (managed.ts step 4).
	const threadId = (await as.request<{ thread: { id: string } }>('thread/start', { cwd: '/tmp/cos' })).thread.id;
	const provider = codexFusedProvider({
		session: async () => ({ sock: '/tmp/s.sock', threadId, instructions: o.instructions === undefined ? 'You are the voice of this harness.' : o.instructions }),
		connect: async () => as,
		clock: realClock,
		answerTimeoutMs: 300,
		...o.profile,
		...(o.turnTimeoutMs ? { turnTimeoutMs: o.turnTimeoutMs } : {}),
	});
	return { fake, as, threadId, provider };
}

/** Collects a delegation's events as they come. */
function follow(it: AsyncIterable<DelegationEvent>) {
	const events: DelegationEvent[] = [];
	const done = (async () => {
		for await (const e of it) events.push(e);
	})();
	return { events, done };
}

describe('delegationInput', () => {
	it('reads the request out of a realtime delegation item, and nothing out of other text', () => {
		expect(delegationInput('<realtime_delegation>\n  <input>Count the files</input>\n  <transcript_delta>user: Count the files</transcript_delta>\n</realtime_delegation>')).toBe('Count the files');
		expect(delegationInput('Count the files')).toBeNull();
	});
});

describe('codexFusedProvider', () => {
	it('starts GPT-Live on the session\'s own thread with the harness voice instructions first', async () => {
		const { fake, threadId, provider } = await setup();
		const s = await provider.open(REQ, new AbortController().signal);
		expect(s.media).toEqual({ kind: 'webrtc', sdp: 'v=0 the-answer' });
		expect(s.providerSessionId).toBe(threadId);
		expect(fake.core.calls('thread/realtime/start')[0]!.params).toEqual({
			threadId, version: 'v3', outputModality: 'audio', transport: { type: 'webrtc', sdp: 'v=0 offer' },
			clientManagedHandoffs: true, includeStartupContext: false,
			initialItems: [{ role: 'developer', text: 'You are the voice of this harness.' }],
		});
		// No thread of its own, no turn started.
		expect(fake.core.calls('thread/start')).toHaveLength(1);
		expect(fake.core.calls('turn/start')).toHaveLength(0);
		expect(provider.capabilities().seed).toBeNull();
	});

	it('a live profile is the same call with its own readout rules: stock keeps the instructions, stock-bare sends none', async () => {
		const stock = await setup({ profile: LIVE_PROFILES.stock });
		await stock.provider.open(REQ, new AbortController().signal);
		expect(stock.fake.core.calls('thread/realtime/start')[0]!.params).toMatchObject({
			clientManagedHandoffs: true, includeStartupContext: false,
			initialItems: [{ role: 'developer', text: 'You are the voice of this harness.' }],
		});
		expect(stock.provider.capabilities()).toMatchObject({ maxSayChars: 3900, readout: { park: false, pace: 'at-once', shape: 'whole', confirm: 'caption' } });
		const bare = await setup({ profile: LIVE_PROFILES['stock-bare'] });
		await bare.provider.open(REQ, new AbortController().signal);
		expect(bare.fake.core.calls('thread/realtime/start')[0]!.params).not.toHaveProperty('initialItems');
		const context = await setup({ profile: LIVE_PROFILES['stock-music-context'] });
		await context.provider.open(REQ, new AbortController().signal);
		expect(context.fake.core.calls('thread/realtime/start')[0]!.params).toMatchObject({ includeStartupContext: true, clientManagedHandoffs: true });
		expect(context.provider.capabilities()).toEqual((await setup({ profile: LIVE_PROFILES['stock-music'] })).provider.capabilities());
		expect((await setup()).provider.capabilities().readout).toBeUndefined();
	});

	it('uses the engine\'s instructions when the session has none', async () => {
		const { fake, provider } = await setup({ instructions: null });
		await provider.open(REQ, new AbortController().signal);
		expect(fake.core.calls('thread/realtime/start')[0]!.params.initialItems).toEqual([{ role: 'developer', text: 'ENGINE PROMPT' }]);
	});

	it('follows the turn Codex starts for a handoff: commentary is progress, the final is the result', async () => {
		const { fake, threadId, provider } = await setup();
		const s = await provider.open(REQ, new AbortController().signal);
		const voice: VoiceEvent[] = [];
		s.onEvent((e) => voice.push(e));
		fake.core.pushFusedHandoff('h1', 'How many terminals are running');
		await wait();
		expect(voice).toContainEqual({ type: 'handoff', id: 'h1', text: 'How many terminals are running' });
		const d = follow(provider.delegate('cos', { id: 'h1', text: 'How many terminals are running', via: 'call' }));
		fake.core.pushAgentMessage(threadId, 'commentary', 'Checking hc.');
		await wait();
		fake.core.pushAgentMessage(threadId, 'final_answer', 'Twelve terminals are running.');
		fake.core.endTurn(threadId);
		await d.done;
		expect(d.events).toEqual([
			{ type: 'accepted' },
			{ type: 'progress', text: 'Checking hc.' },
			{ type: 'result', text: 'Twelve terminals are running.', status: 'ok', final: true },
		]);
		// It never started, steered or interrupted a turn.
		for (const m of ['turn/start', 'turn/steer', 'turn/interrupt']) expect(fake.core.calls(m)).toHaveLength(0);
		await s.say('Twelve terminals are running.');
		expect(fake.core.calls('thread/realtime/appendSpeech')[0]!.params).toEqual({ threadId, text: 'Twelve terminals are running.' });
	});

	it('folds a handoff that steered the running turn: one final, for the newest, the older merged into it', async () => {
		const { fake, threadId, provider } = await setup();
		await provider.open(REQ, new AbortController().signal);
		const t1 = fake.core.pushFusedHandoff('h1', 'Count the files');
		const d1 = follow(provider.delegate('cos', { id: 'h1', text: 'Count the files', via: 'call' }));
		await wait();
		const t2 = fake.core.pushFusedHandoff('h2', 'And the terminals');
		const d2 = follow(provider.delegate('cos', { id: 'h2', text: 'And the terminals', via: 'call' }));
		expect(t2).toBe(t1);
		await wait();
		fake.core.pushAgentMessage(threadId, 'final_answer', 'Eight files and twelve terminals.');
		fake.core.endTurn(threadId);
		await Promise.all([d1.done, d2.done]);
		expect(d1.events).toEqual([{ type: 'accepted' }, { type: 'merged', into: 'h2' }]);
		expect(d2.events).toEqual([{ type: 'accepted' }, { type: 'result', text: 'Eight files and twelve terminals.', status: 'ok', final: true }]);
	});

	it('parks and resumes on the same thread: the turn runs on, and its final is delivered while the voice is away', async () => {
		const { fake, threadId, provider } = await setup();
		const s1 = await provider.open(REQ, new AbortController().signal);
		fake.core.pushFusedHandoff('h1', 'Run the long check');
		const d = follow(provider.delegate('cos', { id: 'h1', text: 'Run the long check', via: 'call' }));
		await wait();
		await s1.close();
		expect(fake.core.calls('thread/realtime/stop')).toEqual([expect.objectContaining({ params: { threadId } })]);
		fake.core.pushAgentMessage(threadId, 'final_answer', 'The check passed.');
		fake.core.endTurn(threadId);
		await d.done;
		expect(d.events.at(-1)).toEqual({ type: 'result', text: 'The check passed.', status: 'ok', final: true });
		const s2 = await provider.open({ ...REQ, media: { kind: 'webrtc', sdp: 'v=0 offer-2' } }, new AbortController().signal);
		const starts = fake.core.calls('thread/realtime/start');
		expect(starts).toHaveLength(2);
		expect(starts[1]!.params).toMatchObject({ threadId, transport: { type: 'webrtc', sdp: 'v=0 offer-2' }, initialItems: [{ role: 'developer', text: 'You are the voice of this harness.' }] });
		expect(s2.providerSessionId).toBe(threadId);
	});

	it('fails a handoff whose turn is interrupted without an answer', async () => {
		const { fake, threadId, provider } = await setup();
		await provider.open(REQ, new AbortController().signal);
		fake.core.pushFusedHandoff('h1', 'Deploy it');
		const d = follow(provider.delegate('cos', { id: 'h1', text: 'Deploy it', via: 'call' }));
		await wait();
		fake.core.endTurn(threadId, 'interrupted');
		await d.done;
		expect(d.events.at(-1)).toEqual({ type: 'failed', message: 'the Codex turn was interrupted' });
	});

	it('fails a handoff no turn takes, after the wait', async () => {
		const { provider } = await setup({ turnTimeoutMs: 30 });
		await provider.open(REQ, new AbortController().signal);
		const d = follow(provider.delegate('cos', { id: 'lost', text: 'Hello', via: 'call' }));
		await d.done;
		expect(d.events.at(-1)).toEqual({ type: 'failed', message: 'Codex put the request on no turn' });
	});

	it('a typed request is the user writing in the session: it starts a turn when none runs, and steers the one that does', async () => {
		const { fake, threadId, provider } = await setup();
		const d = follow(provider.delegate('cos', { id: 'x1', text: 'What is on my plate', via: 'text' }));
		await d.done;
		expect(fake.core.calls('turn/start')[0]!.params).toMatchObject({ threadId, input: [{ type: 'text', text: 'What is on my plate' }] });
		expect(d.events.at(-1)).toEqual({ type: 'result', text: 'Answer: What is on my plate', status: 'ok', final: true });

		await provider.open(REQ, new AbortController().signal);
		const turnId = fake.core.pushFusedHandoff('h1', 'Check the build');
		const d1 = follow(provider.delegate('cos', { id: 'h1', text: 'Check the build', via: 'call' }));
		const d2 = follow(provider.delegate('cos', { id: 'x2', text: 'Also the tests', via: 'text' }));
		await wait();
		expect(fake.core.calls('turn/steer')[0]!.params).toMatchObject({ threadId, expectedTurnId: turnId, input: [{ type: 'text', text: 'Also the tests' }] });
		fake.core.pushAgentMessage(threadId, 'final_answer', 'Build and tests are green.');
		fake.core.endTurn(threadId);
		await Promise.all([d1.done, d2.done]);
		expect(d1.events.at(-1)).toEqual({ type: 'merged', into: 'x2' });
		expect(d2.events.at(-1)).toEqual({ type: 'result', text: 'Build and tests are green.', status: 'ok', final: true });
	});

	it('cancel interrupts the request\'s turn', async () => {
		const { fake, threadId, provider } = await setup();
		await provider.open(REQ, new AbortController().signal);
		const turnId = fake.core.pushFusedHandoff('h1', 'Long job');
		const d = follow(provider.delegate('cos', { id: 'h1', text: 'Long job', via: 'call' }));
		await wait();
		await provider.cancel('cos', 'h1');
		await d.done;
		expect(fake.core.calls('turn/interrupt')[0]!.params).toEqual({ threadId, turnId });
		expect(d.events.at(-1)).toMatchObject({ type: 'failed' });
	});
});
