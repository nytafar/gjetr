// Replays the CoS call of 12 Dec 2026, 16:15–16:24 UTC, from fixtures/engine/cos-handoff-flood.jsonl:
// the handoffs, utterances and results in their recorded order and timing, with the words replaced
// by neutral text. On that call the voice provider re-emitted one utterance's handoff 74 times, CoS
// ran 81 turns for 6 requests, and the host spoke 47 results, most of them the same status.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientMessage, fakeClock, linkPair, type HostMessage } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { createLiveEngine, DEFAULT_POLICY } from '../src/index.ts';
import { nearlySame } from '../src/same.ts';
import { fakeTargets, fakeVoiceProvider, memoryLineStore } from '../src/testing/index.ts';

type Step = { t: number; type: 'call-start' | 'call-end' | 'user' | 'assistant' | 'handoff' | 'progress' | 'result' | 'said'; id?: string; text?: string };

const steps: Step[] = readFileSync(join(import.meta.dirname, '../../../fixtures/engine/cos-handoff-flood.jsonl'), 'utf8')
	.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Step);

const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

describe('replay: the handoff flood of 12 Dec', () => {
	it('the recording is what the old host did', () => {
		const handoffs = steps.filter((s) => s.type === 'handoff');
		expect(handoffs).toHaveLength(81);
		expect(new Set(handoffs.map((s) => s.text)).size).toBe(6);
		expect(steps.filter((s) => s.type === 'result')).toHaveLength(81);
		expect(steps.filter((s) => s.type === 'said')).toHaveLength(47);
	});

	it('collapses to one CoS turn per distinct request and says nothing twice', async () => {
		const clock = fakeClock(Date.parse('2026-12-12T16:15:20Z'));
		const voice = fakeVoiceProvider();
		const targets = fakeTargets();
		const store = memoryLineStore();
		const engine = createLiveEngine({
			voice, targets, store, clock,
			config: { host: { id: 'h', name: 'h', version: '0' }, prompts: { cos: 'COS', session: 'S' }, policy: DEFAULT_POLICY },
		});
		const { server, client } = linkPair();
		engine.attach(server, { id: 'phone', kind: 'phone', name: 'phone' });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		const send = async (body: Parameters<typeof clientMessage>[0]) => {
			client.send(clientMessage(body));
			await settle();
		};
		await send({ t: 'hello', protocols: [1], app: { name: 'replay', version: '0' } });

		const requested = () => new Set(targets.requests.map((r) => r.req.id));
		let now = 0;
		for (const s of steps) {
			while (now < s.t) {
				const step = Math.min(1000, s.t - now);
				clock.advance(step);
				now += step;
				await settle();
			}
			const v = voice.sessions.at(-1);
			switch (s.type) {
				case 'call-start':
					await send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: { kind: 'webrtc', sdp: 'v=0 offer' } });
					await send({ t: 'call.state', callId: 'c1', media: 'connected' });
					break;
				case 'user':
					v!.user(s.text!);
					break;
				case 'assistant':
					v!.assistant(s.text!);
					break;
				case 'handoff':
					v!.handoff(s.id!, s.text!);
					break;
				case 'progress':
					if (requested().has(s.id!)) targets.push(s.id!, { type: 'progress', text: s.text! });
					break;
				case 'result':
					// Only requests the host actually sent to CoS have a result.
					if (requested().has(s.id!)) targets.push(s.id!, { type: 'result', text: s.text!, status: 'ok', final: true });
					break;
				case 'call-end':
					await send({ t: 'call.end', callId: 'c1' });
					break;
				case 'said':
					break; // what the old host spoke; the new one decides for itself
			}
			await settle();
		}

		// One CoS turn per distinct request; every repeat joined one and is logged.
		const asked = targets.requests.map((r) => r.req.text);
		expect(asked).toHaveLength(6);
		expect(new Set(asked).size).toBe(6);
		expect(store.all.filter((e) => e.kind === 'joined')).toHaveLength(75);

		// Nothing spoken twice, nor nearly so.
		const said = voice.sessions[0]!.said;
		for (let i = 0; i < said.length; i++) for (let j = i + 1; j < said.length; j++) expect(nearlySame(said[i]!, said[j]!)).toBe(false);
		// The first answer, the flood's one answer, and the newest answer at the end; the results
		// overtaken by a newer request stay unheard for the app.
		expect(said).toEqual(['The answer is that the pier is painted.', 'The north store has three crates.', 'The bike is in the garage now.']);
		const results = store.all.filter((e) => e.kind === 'result').map((e) => e.delegationId);
		const heard = new Set(store.all.filter((e) => e.kind === 'said').map((e) => e.delegationId));
		expect(results.filter((id) => !heard.has(id))).toHaveLength(3);
		await engine.shutdown();
	}, 30_000);
});
