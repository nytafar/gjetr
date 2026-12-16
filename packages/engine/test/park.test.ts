// Design 06: call parking. The voice session is stopped while a delegation runs and brought back
// when there is something to say, the user taps, or they start to talk; the call itself goes on.
import { clientMessage, fakeClock, linkPair, type ClientBody, type HostMessage } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { createLiveEngine, DEFAULT_POLICY, type EngineConfig, type EnginePolicy } from '../src/index.ts';
import { fakeTargets, fakeVoiceProvider, memoryLineStore } from '../src/testing/index.ts';

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

const OFFER = { kind: 'webrtc' as const, sdp: 'v=0 offer' };
const OFFER2 = { kind: 'webrtc' as const, sdp: 'v=0 offer again' };
const PARK = DEFAULT_POLICY.parkAfterMs;

function setup(opts: { policy?: Partial<EnginePolicy>; parkAfterMs?: () => number } = {}) {
	const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
	const voice = fakeVoiceProvider();
	const targets = fakeTargets();
	const store = memoryLineStore();
	const config: EngineConfig = {
		host: { id: 'h1', name: 'test-host', version: '0.0.0' },
		prompts: { cos: 'COS-PROMPT', session: 'SESSION-PROMPT' },
		policy: { ...DEFAULT_POLICY, ...opts.policy },
	};
	const reports: string[] = [];
	const engine = createLiveEngine({ voice, targets, store, clock, config, report: (_l, m) => { reports.push(m); if (process.env.PARK_DEBUG) console.log(clock.now() - Date.parse('2026-12-12T10:00:00Z'), m); }, ...(opts.parkAfterMs ? { parkAfterMs: opts.parkAfterMs } : {}) });

	async function connect(features: string[] | null = ["park"], id = "phone-1") {
		const { server, client } = linkPair();
		engine.attach(server, { id, kind: 'phone', name: id });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		const send = async (body: ClientBody) => {
			client.send(clientMessage(body));
			await settle();
		};
		await send({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, ...(features ? { features } : {}) });
		return { client, inbox, send, of: <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t) };
	}
	type Dev = Awaited<ReturnType<typeof connect>>;

	/** A connected call on CoS with one handoff running. */
	async function waiting(dev: Dev) {
		await dev.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		await dev.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		const v = voice.last();
		v.user('How many files are there?');
		v.handoff('h1', 'How many files are there?');
		await settle();
		return v;
	}
	async function advance(ms: number) {
		clock.advance(ms);
		await settle();
	}
	return { clock, voice, targets, store, engine, connect, waiting, advance, reports };
}

describe('parking (design 06)', () => {
	it('offers park in welcome to a client that asks; the call is parked after parkAfterMs of quiet with a delegation open', async () => {
		const t = setup();
		const d = await t.connect();
		expect(d.of('welcome')[0]!.features).toEqual(['park']);
		const v = await t.waiting(d);
		await t.advance(PARK - 1);
		expect(d.of('call.parked')).toEqual([]);
		await t.advance(1);
		expect(d.of('call.parked')).toEqual([{ v: 1, t: 'call.parked', callId: 'c1' }]);
		// The voice session is stopped; the call goes on.
		expect(v.closed).toBe(true);
		expect(d.of('call.ended')).toEqual([]);
		expect(t.store.all.map((e) => e.kind)).toContain('park');
		expect(t.store.all.find((e) => e.kind === 'park')).toMatchObject({ callId: 'c1', providerSessionId: v.providerSessionId });
	});

	it('never parks a client that did not ask (an older phone): it keeps the voice as before', async () => {
		const t = setup();
		const d = await t.connect(null);
		const v = await t.waiting(d);
		await t.advance(5 * PARK);
		expect(d.of('call.parked')).toEqual([]);
		expect(v.closed).toBe(false);
		// The old cap still applies.
		await t.advance(DEFAULT_POLICY.pendingHoldMs);
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'idle' });
	});

	it('follows the host setting; 0 means never', async () => {
		let ms = 0;
		const t = setup({ parkAfterMs: () => ms });
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(10 * PARK);
		expect(d.of('call.parked')).toEqual([]);
		ms = 30_000;
		const v = t.voice.last();
		v.user('hallo?');
		await t.advance(29_999);
		expect(d.of('call.parked')).toEqual([]);
		await t.advance(1);
		expect(d.of('call.parked')).toHaveLength(1);
	});

	it('does not park without an open delegation, while something waits to be said, or while it is speaking', async () => {
		const t = setup();
		const d = await t.connect();
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		await t.advance(3 * PARK);
		expect(d.of('call.parked')).toEqual([]); // nothing open: idle close as before
		const v = t.voice.last();
		v.handoff('h1', 'Tell filene');
		v.handoff('h2', 'Og mappene');
		await settle();
		t.targets.push('h1', { type: 'result', text: 'Twelve files. '.repeat(20), status: 'ok', final: true });
		await settle();
		// h2 is still open, but h1's answer is being said (busy until the estimate runs out).
		expect(v.said).toHaveLength(1);
		const speaking = (v.said[0]!.length / DEFAULT_POLICY.charsPerSec) * 1000 + 1000;
		await t.advance(speaking - 1);
		expect(d.of('call.parked')).toEqual([]);
		await t.advance(PARK + 1);
		expect(d.of('call.parked')).toHaveLength(1);
	});

	it('counts transcripts as activity, but not re-emitted handoffs', async () => {
		const t = setup();
		const d = await t.connect();
		const v = await t.waiting(d);
		await t.advance(PARK - 1000);
		v.assistant('I am checking.', false);
		await t.advance(PARK - 1000);
		expect(d.of('call.parked')).toEqual([]);
		for (let i = 0; i < 10; i++) v.handoff(`r${i}`, 'How many files are there?');
		await t.advance(1000);
		expect(d.of('call.parked')).toHaveLength(1);
		expect(t.targets.requests).toHaveLength(1);
	});

	it('a result wakes the parked call; call.resume opens a new session with the line seed, and the result is spoken there', async () => {
		const t = setup();
		const d = await t.connect();
		const first = await t.waiting(d);
		await t.advance(PARK);
		t.targets.push('h1', { type: 'result', text: 'There are twelve files.', status: 'ok', final: true });
		await settle();
		expect(d.of('call.wake')).toEqual([{ v: 1, t: 'call.wake', callId: 'c1' }]);
		expect(d.of('event').some((e) => e.event.type === 'attention')).toBe(false);
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'wake' });
		expect(t.voice.sessions).toHaveLength(2);
		const second = t.voice.last();
		expect(second).not.toBe(first);
		expect(second.request.media).toEqual(OFFER2);
		expect(second.request.instructions).toBe('COS-PROMPT');
		expect(second.request.seed.map((s) => s.text).join('\n')).toContain('How many files are there?');
		expect(d.of('call.resumed')).toEqual([{ v: 1, t: 'call.resumed', callId: 'c1', media: second.media }]);
		expect(second.said).toEqual([]);
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		expect(second.said).toEqual(['There are twelve files.']);
		expect(first.said).toEqual([]);
		expect(t.store.all.filter((e) => e.kind === 'resume')).toMatchObject([{ status: 'wake' }]);
		expect(t.store.all.filter((e) => e.kind === 'said').map((e) => e.delegationId)).toEqual(['h1']);
	});

	it('resumes on a tap or on speech with nothing to say yet, and parks again while the delegation still runs', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'tap' });
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		expect(d.of('call.resumed')).toHaveLength(1);
		await t.advance(PARK - 1);
		expect(d.of('call.parked')).toHaveLength(1);
		await t.advance(1);
		expect(d.of('call.parked')).toHaveLength(2);
	});

	it('after a resume by speech, a result waits for the user to finish before it is spoken', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'speech' });
		t.targets.push('h1', { type: 'result', text: 'There are twelve files.', status: 'ok', final: true });
		await settle();
		expect(d.of('call.wake')).toEqual([]); // already coming back
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		const v = t.voice.last();
		expect(v.said).toEqual([]);
		v.user('and how many', false);
		await t.advance(DEFAULT_POLICY.quietMs - 1);
		expect(v.said).toEqual([]);
		await t.advance(DEFAULT_POLICY.quietMs + 1);
		expect(v.said).toEqual(['There are twelve files.']);
	});

	it('a held parked call is not woken by a result; taking it off hold wakes it', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await d.send({ t: 'call.state', callId: 'c1', held: true });
		t.targets.push('h1', { type: 'result', text: 'There are twelve files.', status: 'ok', final: true });
		await settle();
		expect(d.of('call.wake')).toEqual([]);
		expect(d.of('event').some((e) => e.event.type === 'attention')).toBe(true);
		await d.send({ t: 'call.state', callId: 'c1', held: false });
		expect(d.of('call.wake')).toHaveLength(1);
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'wake' });
		await d.send({ t: 'call.state', callId: 'c1', media: 'connected' });
		expect(t.voice.last().said).toEqual(['There are twelve files.']);
	});

	it('a parked call lives as long as the target works, up to parkedMaxMs; with nothing open it closes as an idle call', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await t.advance(DEFAULT_POLICY.pendingHoldMs * 2);
		expect(d.of('call.ended')).toEqual([]);
		await t.advance(DEFAULT_POLICY.parkedMaxMs - DEFAULT_POLICY.pendingHoldMs * 2);
		expect(d.of('call.ended')[0]).toMatchObject({ callId: 'c1', reason: 'idle' });

		const u = setup();
		const e = await u.connect();
		await u.waiting(e);
		await u.advance(PARK);
		// The user reads the answer in the app meanwhile: nothing is open and nothing waits.
		u.targets.push('h1', { type: 'result', text: 'Tolv.', status: 'ok', final: true });
		await settle();
		await e.send({ t: 'line.heard', lineId: 'cos', delegationIds: ['h1'] });
		await u.advance(DEFAULT_POLICY.idleCloseMs);
		expect(e.of('call.ended')[0]).toMatchObject({ reason: 'idle' });
	});

	it('ignores media states from the dropped peer while parked', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await d.send({ t: 'call.state', callId: 'c1', media: 'disconnected' });
		await d.send({ t: 'call.state', callId: 'c1', media: 'failed' });
		expect(d.of('call.ended')).toEqual([]);
	});

	it('ends the call when the voice does not come back, and leaves the result unheard', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		t.targets.push('h1', { type: 'result', text: 'Tolv.', status: 'ok', final: true });
		await settle();
		t.voice.failNext('quota', 'usage limit');
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'wake' });
		expect(d.of('call.ended')[0]).toMatchObject({ callId: 'c1', reason: 'error', message: 'usage limit' });
		await d.send({ t: 'line.history', reqId: 'r1', lineId: 'cos' });
		expect(d.of('line.history')[0]!.items.find((i) => i.kind === 'result')).toMatchObject({ delegationId: 'h1', unheard: true });
		// A resume for the ended call is told so.
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'tap' });
		expect(d.of('call.ended')).toHaveLength(2);
	});

	it('wakes a parked owner again when it comes back after a lost link', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		d.client.close();
		await settle();
		t.targets.push('h1', { type: 'result', text: 'Tolv.', status: 'ok', final: true });
		await settle();
		const back = await t.connect();
		expect(back.of('call.wake')).toEqual([{ v: 1, t: 'call.wake', callId: 'c1' }]);
		await back.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'wake' });
		expect(back.of('call.resumed')).toHaveLength(1);
	});

	it('takes call.resume only from the device on the call, and once', async () => {
		const t = setup();
		const d = await t.connect();
		const other = await t.connect(['park'], 'watch-1');
		await t.waiting(d);
		await t.advance(PARK);
		await other.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'tap' });
		expect(t.voice.sessions).toHaveLength(1);
		const hold = t.voice.holdNext();
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'tap' });
		await d.send({ t: 'call.resume', callId: 'c1', media: OFFER2, why: 'speech' });
		hold.release();
		await settle();
		expect(t.voice.sessions).toHaveLength(2);
		expect(d.of('call.resumed')).toHaveLength(1);
		expect(other.of('call.resumed')).toEqual([]);
	});

	// 13 Dec 13:14:50: a parked call ended «hangup» 12 s after parking, and nothing said why. The
	// phone's call.end carries its reason (bad-media from a failed resume, or who hung up); it has to
	// reach the line log and the journal so hangup and a failed wake can be told apart.
	it('keeps the reason a device gives in call.end: in the line log and the journal', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		expect(d.of('call.parked')).toHaveLength(1);
		await d.send({ t: 'call.end', callId: 'c1', reason: 'bad-media' });
		expect(d.of('call.ended')).toEqual([{ v: 1, t: 'call.ended', callId: 'c1', reason: 'hangup' }]);
		expect(t.store.all.find((e) => e.kind === 'call-end')).toMatchObject({ callId: 'c1', status: 'hangup', endedBy: 'bad-media' });
		expect(t.reports).toContain('call c1 ended: hangup (bad-media, parked)');
	});

	it('says in the journal that a call ended while parked, also without a reason', async () => {
		const t = setup();
		const d = await t.connect();
		await t.waiting(d);
		await t.advance(PARK);
		await d.send({ t: 'call.end', callId: 'c1' });
		expect(t.reports).toContain('call c1 ended: hangup (parked)');
		expect(t.store.all.find((e) => e.kind === 'call-end')).not.toHaveProperty('endedBy');
	});
});
