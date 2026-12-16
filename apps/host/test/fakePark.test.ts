// The fake host parks (design 06): `serve --fake`'s composition behind the real engine, on a fake clock.
// Kotlin's cross test drives the same over a WebSocket in real time.
import { clientMessage, fakeClock, linkPair, type ClientBody, type HostMessage } from '@gjetr-live/protocol';
import { createLiveEngine, DEFAULT_POLICY } from '@gjetr-live/engine';
import { memoryLineStore } from '@gjetr-live/engine/testing';
import { describe, expect, it } from 'vitest';
import { DEMO_ANSWER_PREFIX, DEMO_UTTERANCE, FAKE_SLOW_MS, fakeComposition, SLOW_LINE } from '../src/fake.ts';

const settle = async () => {
	for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};
const OFFER = { kind: 'webrtc' as const, sdp: 'v=0 offer' };

describe('fake host: parking on the slow line (design 06)', () => {
	it('parks after the setting, wakes on the answer, resumes without replaying the script, and says the answer', async () => {
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const f = fakeComposition(clock, { hostName: 'fake' });
		const engine = createLiveEngine({
			voice: f.voice, targets: f.targets, features: f.features, parkAfterMs: f.parkAfterMs, store: memoryLineStore(), clock,
			config: { host: { id: 'h', name: 'fake', version: '0' }, prompts: { cos: 'C', session: 'S', test: 'T' }, policy: DEFAULT_POLICY },
		});
		const { server, client } = linkPair();
		engine.attach(server, { id: 'p1', kind: 'phone', name: 'p1' });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		const send = async (b: ClientBody) => {
			client.send(clientMessage(b));
			await settle();
		};
		const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
		const advance = async (ms: number) => {
			clock.advance(ms);
			await settle();
		};

		await send({ t: 'hello', protocols: [1], app: { name: 't', version: '0' }, features: ['session', 'park'] });
		expect(of('welcome')[0]!.snapshot.lines.map((l) => l.id)).toContain(SLOW_LINE.id);
		expect(of('host.settings')[0]).toMatchObject({ parkAfterSec: 15 });
		await send({ t: 'host.setting', reqId: 's1', parkAfterSec: 10 });
		await send({ t: 'call.start', callId: 'c1', lineId: SLOW_LINE.id, media: OFFER });
		await send({ t: 'call.state', callId: 'c1', media: 'connected' });
		await advance(800); // the demo script: an utterance and its handoff
		await advance(10_000);
		expect(of('call.parked')).toEqual([{ v: 1, t: 'call.parked', callId: 'c1' }]);
		await advance(FAKE_SLOW_MS - 10_000);
		expect(of('call.wake')).toHaveLength(1);
		await send({ t: 'call.resume', callId: 'c1', media: OFFER, why: 'wake' });
		expect(of('call.resumed')).toHaveLength(1);
		await send({ t: 'call.state', callId: 'c1', media: 'connected' });
		await advance(1000);
		const said = of('event').flatMap((e) => (e.event.type === 'transcript' && e.event.role === 'assistant' ? [e.event.text] : []));
		// The outcome comes first, as a word for the voice to say in its own language.
		expect(said).toEqual([`Checked. ${DEMO_ANSWER_PREFIX}: ${DEMO_UTTERANCE}`]);
		// The script ran once: one user utterance, one delegation.
		expect(of('event').filter((e) => e.event.type === 'transcript' && e.event.role === 'user')).toHaveLength(1);
		await engine.shutdown();
		f.close();
	});
});
