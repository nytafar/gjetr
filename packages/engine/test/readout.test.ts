// A provider's readout rules (ports.ts Readout): the stock Codex Live profile's, beside the engine's own.
import { clientMessage, fakeClock, linkPair, type ClientBody, type HostMessage } from '@gjetr/protocol';
import { describe, expect, it } from 'vitest';
import { createLiveEngine, DEFAULT_POLICY, type EngineConfig, type LogEntry, type Readout } from '../src/index.ts';
import { fakeTargets, fakeVoiceProvider, memoryLineStore } from '../src/testing/index.ts';

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const OFFER = { kind: 'webrtc' as const, sdp: 'v=0 offer' };
const STOCK: Readout = { park: false, pace: 'at-once', settleMs: 0, shape: 'whole', dedupe: false, backlog: false, confirm: 'caption' };

function setup(readout: Readout = STOCK, initial: LogEntry[] = []) {
	const clock = fakeClock(Date.parse('2026-12-20T10:00:00Z'));
	const voice = fakeVoiceProvider({ capabilities: { readout, maxSayChars: 100 } });
	const targets = fakeTargets();
	const store = memoryLineStore(initial);
	const config: EngineConfig = { host: { id: 'h1', name: 'test-host', version: '0.0.0' }, prompts: { cos: 'COS', session: 'SESSION' }, policy: DEFAULT_POLICY };
	const reports: string[] = [];
	const engine = createLiveEngine({ voice, targets, store, clock, config, report: (_l, m) => reports.push(m) });
	async function connect() {
		const { server, client } = linkPair();
		engine.attach(server, { id: 'phone-1', kind: 'phone', name: 'phone-1' });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		const send = async (body: ClientBody) => {
			client.send(clientMessage(body));
			await settle();
		};
		await send({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, features: ['park'] });
		return { inbox, send, of: <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t) };
	}
	/** A connected call on CoS with one handoff running. */
	async function waiting(dev: Awaited<ReturnType<typeof connect>>) {
		await dev.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		await dev.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		const v = voice.last();
		v.user('How many files are there?');
		v.handoff('h1', 'How many files are there?');
		await settle();
		return v;
	}
	const advance = async (ms: number) => {
		clock.advance(ms);
		await settle();
	};
	const kinds = (k: string) => store.all.filter((e) => e.kind === k);
	return { voice, targets, store, connect, waiting, advance, reports, kinds };
}

describe('readout rules of a provider (the stock Codex Live profile)', () => {
	it('names the provider at call start and never parks', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		expect(t.kinds('call-start')[0]).toMatchObject({ provider: 'fake' });
		await t.advance(10 * DEFAULT_POLICY.parkAfterMs);
		expect(d.of('call.parked')).toEqual([]);
		expect(v.closed).toBe(false);
	});

	it('tells the device whether its hold music plays while the agent works, when the provider says', async () => {
		const quiet = setup({ ...STOCK, workMusic: false });
		const d = await quiet.connect();
		await quiet.waiting(d);
		expect(d.of('call.accepted')[0]).toMatchObject({ workMusic: false });
		const music = setup({ ...STOCK, workMusic: true });
		const d2 = await music.connect();
		await music.waiting(d2);
		expect(d2.of('call.accepted')[0]).toMatchObject({ workMusic: true });
		const unsaid = setup();
		const d3 = await unsaid.connect();
		await unsaid.waiting(d3);
		expect(d3.of('call.accepted')[0]).not.toHaveProperty('workMusic');
	});

	it('says a result when it comes, as written, with no wait for quiet', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		v.user('and one more thing', false); // the line is not quiet
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: '**Eight** files.\n\n---\nshown too', status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual(['**Eight** files.\n\n---\nshown too']);
	});

	it('counts a result as said only when the voice starts to talk after it', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: 'Eight files.', status: 'ok', final: true });
		await settle();
		expect(t.kinds('speak')).toHaveLength(1);
		expect(t.kinds('said')).toEqual([]);
		await t.advance(60_000);
		expect(t.kinds('said')).toEqual([]);
		v.assistant('I see', false);
		await settle();
		expect(t.kinds('said')).toHaveLength(1);
		expect(t.reports.some((r) => r.startsWith('voice began 60000 ms after say'))).toBe(true);
	});

	it('does not take the end of what the voice was already saying as the answer being voiced', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		v.emit({ type: 'transcript', role: 'assistant', text: 'I am', final: false, itemId: 'a1' });
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: 'Eight files.', status: 'ok', final: true });
		await settle();
		v.emit({ type: 'transcript', role: 'assistant', text: 'I am checking.', final: true, itemId: 'a1' });
		await settle();
		expect(t.kinds('said')).toEqual([]);
		v.emit({ type: 'transcript', role: 'assistant', text: 'Eight', final: false, itemId: 'a2' });
		await settle();
		expect(t.kinds('said')).toHaveLength(1);
	});

	it('leaves an answer too long for one say unspoken and unheard', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: 'x'.repeat(101), status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual([]);
		expect(t.kinds('said')).toEqual([]);
	});

	it('does not hold the next result for an estimated speaking time, nor drop a repeat', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: 'Eight files in all.', status: 'ok', final: true });
		await settle();
		v.user('Say that again');
		v.handoff('h2', 'Say that again');
		await settle();
		t.targets.push(t.targets.requests[1]!.req.id, { type: 'result', text: 'Eight files in all.', status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual(['Eight files in all.', 'Eight files in all.']);
	});

	it('does not speak what was unheard before the call', async () => {
		const at = '2026-12-20T09:00:00.000Z';
		const t = setup(STOCK, [
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'old', text: 'earlier' },
			{ at, lineId: 'cos', kind: 'result', delegationId: 'old', text: 'An old answer.', status: 'ok' },
		]);
		const d = await t.connect();
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		await t.advance(30_000);
		expect(t.voice.last().said).toEqual([]);
	});

	it('waits settleMs after the media connects before the first say', async () => {
		const t = setup({ ...STOCK, settleMs: 2000 });
		const d = await t.connect();
		const v = await t.waiting(d);
		t.targets.push(t.targets.requests[0]!.req.id, { type: 'result', text: 'Eight files.', status: 'ok', final: true });
		await t.advance(1999);
		expect(v.said).toEqual([]);
		await t.advance(1);
		expect(v.said).toEqual(['Eight files.']);
	});
});
