import { clientMessage, fakeClock, linkPair, type ClientBody, type Device, type HostMessage } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { createLiveEngine, DEFAULT_POLICY, type EngineConfig, type LogEntry, type Targets } from '../src/index.ts';
import { echoTargets, fakeTargets, fakeVoiceProvider, memoryLineStore } from '../src/testing/index.ts';

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((r) => setTimeout(r, 0));
	}
};

const OFFER = { kind: 'webrtc' as const, sdp: 'v=0 offer' };

function setup(opts: { targets?: Targets; initialLog?: LogEntry[]; prompts?: EngineConfig['prompts'] } = {}) {
	const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
	const voice = fakeVoiceProvider();
	const targets = opts.targets ?? fakeTargets();
	const store = memoryLineStore(opts.initialLog);
	const config: EngineConfig = {
		host: { id: 'h1', name: 'test-host', version: '0.0.0' },
		prompts: opts.prompts ?? { cos: 'COS-PROMPT', session: 'SESSION-PROMPT' },
		policy: DEFAULT_POLICY,
	};
	const engine = createLiveEngine({ voice, targets, store, clock, config });

	async function connect(id = 'phone-1', kind: Device['kind'] = 'phone') {
		const { server, client } = linkPair();
		engine.attach(server, { id, kind, name: id });
		const inbox: HostMessage[] = [];
		let closed = false;
		client.onMessage((m) => inbox.push(m));
		client.onClose(() => (closed = true));
		const send = async (body: ClientBody) => {
			client.send(clientMessage(body));
			await settle();
		};
		await send({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' } });
		return {
			client,
			inbox,
			send,
			get closed() {
				return closed;
			},
			of: <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t),
		};
	}

	async function call(dev: Awaited<ReturnType<typeof connect>>, callId = 'c1', lineId = 'cos') {
		await dev.send({ t: 'call.start', callId, lineId, media: OFFER });
		await dev.send({ t: 'call.state', callId, media: 'connected' });
	}

	return { clock, voice, targets, store, engine, connect, call };
}

describe('hello / welcome', () => {
	it('answers hello with welcome, media plan and lines', async () => {
		const t = setup();
		const d = await t.connect();
		const w = d.of('welcome')[0]!;
		expect(w.protocol).toBe(1);
		expect(w.mediaPlan.dataChannels).toEqual(['oai-events']);
		expect(w.snapshot.lines.map((l) => l.id)).toEqual(['cos', 'echo']);
	});
	it('closes the link when no protocol is shared', async () => {
		const t = setup();
		const { server, client } = linkPair();
		t.engine.attach(server, { id: 'x', kind: 'cli', name: 'x' });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		client.send(clientMessage({ t: 'hello', protocols: [7], app: { name: 'x', version: '0' } }));
		await settle();
		expect(inbox[0]).toMatchObject({ t: 'error', fatal: true });
	});
});

describe('call lifecycle', () => {
	it('starts a call: voice opened with line prompt, answer returned, logged', async () => {
		const t = setup();
		const d = await t.connect();
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		expect(t.voice.last().request.instructions).toBe('COS-PROMPT');
		expect(d.of('call.accepted')[0]).toMatchObject({ callId: 'c1', media: { kind: 'webrtc' } });
		expect(t.store.all.map((e) => e.kind)).toEqual(['call-start']);
	});

	it('is idempotent on callId', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		expect(t.voice.sessions).toHaveLength(1);
		expect(d.of('call.accepted')).toHaveLength(2);
	});

	it('logs final transcripts verbatim before fanning out, partials are not logged', async () => {
		const t = setup();
		const d = await t.connect();
		const other = await t.connect('watch-1', 'watch');
		await t.call(d);
		t.voice.last().user('hvor mange ter', false);
		t.voice.last().user('Hvor mange terminaler kjører?');
		await settle();
		const utts = t.store.all.filter((e) => e.kind === 'utterance');
		expect(utts).toEqual([expect.objectContaining({ role: 'user', text: 'Hvor mange terminaler kjører?', callId: 'c1' })]);
		const evs = other.of('event').map((e) => e.event);
		expect(evs).toEqual([
			{ type: 'transcript', role: 'user', text: 'hvor mange ter', final: false },
			{ type: 'transcript', role: 'user', text: 'Hvor mange terminaler kjører?', final: true },
		]);
	});

	it('hangs up on call.end and closes the voice session', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		await d.send({ t: 'call.end', callId: 'c1' });
		expect(d.of('call.ended')[0]).toMatchObject({ callId: 'c1', reason: 'hangup' });
		expect(t.voice.last().closed).toBe(true);
		expect(t.store.all.at(-1)).toMatchObject({ kind: 'call-end', status: 'hangup' });
	});

	it('closes an idle call after idleCloseMs of silence', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		t.clock.advance(DEFAULT_POLICY.idleCloseMs - 1000);
		t.voice.last().user('hallo');
		await settle();
		t.clock.advance(DEFAULT_POLICY.idleCloseMs - 1000);
		await settle();
		expect(d.of('call.ended')).toHaveLength(0);
		t.clock.advance(2000);
		await settle();
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'idle' });
	});

	it('a new call.start takes over the active call', async () => {
		const t = setup();
		const phone = await t.connect();
		const watch = await t.connect('watch-1', 'watch');
		await t.call(phone, 'c1');
		await t.call(watch, 'c2');
		expect(phone.of('call.ended')[0]).toMatchObject({ callId: 'c1', reason: 'taken-over' });
		expect(watch.of('call.accepted')[0]).toMatchObject({ callId: 'c2' });
		expect(t.voice.sessions[0]!.closed).toBe(true);
	});

	it('rejects a second call while one is opening (busy)', async () => {
		const t = setup();
		const phone = await t.connect();
		const watch = await t.connect('watch-1', 'watch');
		const hold = t.voice.holdNext();
		await phone.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		await watch.send({ t: 'call.start', callId: 'c2', lineId: 'cos', media: OFFER });
		expect(watch.of('call.rejected')[0]).toMatchObject({ callId: 'c2', code: 'busy' });
		hold.release();
		await settle();
		expect(phone.of('call.accepted')[0]).toMatchObject({ callId: 'c1' });
	});

	it('rejects with the provider error code', async () => {
		const t = setup();
		const d = await t.connect();
		t.voice.failNext('not-logged-in');
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'cos', media: OFFER });
		expect(d.of('call.rejected')[0]).toMatchObject({ callId: 'c1', code: 'not-logged-in' });
		// the host is free again
		await t.call(d, 'c2');
		expect(d.of('call.accepted')[0]).toMatchObject({ callId: 'c2' });
	});

	it('rejects unknown lines', async () => {
		const t = setup();
		const d = await t.connect();
		await d.send({ t: 'call.start', callId: 'c1', lineId: 'nope', media: OFFER });
		expect(d.of('call.rejected')[0]).toMatchObject({ code: 'unknown-line' });
	});

	it('survives a link drop shorter than the grace period', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		d.client.close('network');
		await settle();
		t.clock.advance(DEFAULT_POLICY.linkGraceMs - 1000);
		const again = await t.connect();
		expect(again.of('welcome')[0]!.snapshot.calls).toEqual([expect.objectContaining({ callId: 'c1', state: 'active' })]);
		t.clock.advance(10_000);
		await settle();
		expect(again.of('call.ended')).toHaveLength(0);
	});

	it('ends the call when the link stays down past the grace period', async () => {
		const t = setup();
		const d = await t.connect();
		const watcher = await t.connect('mod-1', 'mod');
		await t.call(d);
		d.client.close('network');
		await settle();
		t.clock.advance(DEFAULT_POLICY.linkGraceMs + 1);
		await settle();
		expect(watcher.of('call.ended')[0]).toMatchObject({ reason: 'link-lost' });
		expect(t.voice.last().closed).toBe(true);
	});

	it('ends the call when the provider drops it', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		t.voice.last().drop('provider', 'session expired');
		await settle();
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'provider-closed', message: 'session expired' });
	});

	it('ignores late events from an older voice session', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d, 'c1');
		const old = t.voice.last();
		await t.call(d, 'c2');
		old.emit({ type: 'transcript', role: 'user', text: 'sen', final: true, itemId: 'x' });
		await settle();
		expect(t.store.all.filter((e) => e.kind === 'utterance')).toHaveLength(0);
	});

	it('media failed ends the call', async () => {
		const t = setup();
		const d = await t.connect();
		await t.call(d);
		await d.send({ t: 'call.state', callId: 'c1', media: 'failed' });
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'error' });
	});
});

describe('delegation and speech', () => {
	it('routes a handoff to the line target once and speaks the answer when quiet', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'Tell terminaler');
		v.handoff('h1', 'Tell terminaler');
		await settle();
		expect(ft.requests).toEqual([{ lineId: 'cos', req: { id: 'h1', text: 'Tell terminaler' } }]);
		// user still talking when the answer arrives: nothing said yet
		v.user('og en ting til', false);
		ft.push('h1', { type: 'accepted' });
		ft.push('h1', { type: 'result', text: 'Tre terminaler kjører.', status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual([]);
		t.clock.advance(DEFAULT_POLICY.quietMs + 10);
		await settle();
		expect(v.said).toEqual(['Tre terminaler kjører.']);
		expect(t.store.all.map((e) => e.kind)).toEqual(['call-start', 'delegation', 'result', 'said']);
		const states = d.of('event').map((e) => e.event).filter((e) => e.type === 'delegation').map((e) => e.type === 'delegation' && e.state);
		expect(states).toEqual(['sent', 'working', 'done']);
	});

	it('says one chunk at a time and waits for the previous to finish', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'a');
		v.handoff('h2', 'b');
		v.user('a og b');
		await settle();
		ft.push('h1', { type: 'result', text: 'Første svar.', status: 'ok', final: true });
		ft.push('h2', { type: 'result', text: 'Andre svar.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(v.said).toEqual(['Første svar.']);
		t.clock.advance(Math.ceil(('Første svar.'.length / DEFAULT_POLICY.charsPerSec) * 1000) + 1000);
		await settle();
		expect(v.said).toEqual(['Første svar.', 'Andre svar.']);
	});

	it('shapes answers: code removed', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'vis koden');
		await settle();
		ft.push('h1', { type: 'result', text: 'Her er den:\n```ts\nconst x = 1;\n```\nDet var alt.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(v.said).toEqual(['Her er den: (kode utelatt, se sesjonen) Det var alt.']);
	});

	it('an answer with no open call becomes unheard and raises attention, then is spoken on the next call', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		t.voice.last().handoff('h1', 'Undersøk prosjekt A');
		await settle();
		await d.send({ t: 'call.end', callId: 'c1' });
		ft.push('h1', { type: 'result', text: 'Prosjekt A er grønt.', status: 'ok', final: true });
		await settle();
		const att = d.of('event').map((e) => e.event).find((e) => e.type === 'attention');
		expect(att).toMatchObject({ kind: 'result-waiting', delegationId: 'h1' });
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(1);

		await t.call(d, 'c2');
		const v2 = t.voice.last();
		// seed does not contain the unheard answer, but has the open history
		expect(v2.request.seed.some((s) => s.text.includes('grønt'))).toBe(false);
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v2.said).toEqual(['Prosjekt A er grønt.']);
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(0);
	});

	it('keeps the call open while a delegation is pending', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		t.voice.last().handoff('h1', 'lang jobb');
		await settle();
		t.clock.advance(DEFAULT_POLICY.idleCloseMs + 1000);
		await settle();
		expect(d.of('call.ended')).toHaveLength(0);
		t.clock.advance(DEFAULT_POLICY.pendingHoldMs);
		await settle();
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'idle' });
	});

	it('a failed delegation is spoken as a failure', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		t.voice.last().handoff('h1', 'x');
		await settle();
		ft.push('h1', { type: 'failed', message: 'CoS svarer ikke' });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(t.voice.last().said).toEqual(['Det gikk ikke: CoS svarer ikke']);
	});

	it('line.send dispatches text like a spoken handoff', async () => {
		const t = setup({ targets: echoTargets() });
		const d = await t.connect();
		await d.send({ t: 'line.send', lineId: 'echo', delegationId: 'd1', text: 'hei' });
		const evs = d.of('event').map((e) => e.event);
		expect(evs).toContainEqual({ type: 'delegation', delegationId: 'd1', state: 'done', text: 'Du sa: hei' });
		// The asker got the answer as text: no attention, not unheard on the next call.
		expect(evs.some((e) => e.type === 'attention')).toBe(false);
		expect(t.store.all.at(-1)).toMatchObject({ kind: 'said', delegationId: 'd1' });
	});

	it('line.send during a call on that line is spoken on the call', async () => {
		const t = setup({ targets: echoTargets() });
		const d = await t.connect();
		await t.call(d, 'c1', 'echo');
		await d.send({ t: 'line.send', lineId: 'echo', delegationId: 'd1', text: 'hei' });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(t.voice.last().said).toEqual(['Du sa: hei']);
	});
});

describe('instructions', () => {
	it('fills in the line title for a session line', async () => {
		const t = setup({ targets: fakeTargets([{ id: 'hc:t1', kind: 'session', title: 'gjetr-review', state: 'idle', unheard: 0 }]), prompts: { cos: 'COS', session: 'Du er stemmen til {{line}}.' } });
		const d = await t.connect();
		await t.call(d, 'c1', 'hc:t1');
		expect(t.voice.last().request.instructions).toBe('Du er stemmen til gjetr-review.');
	});
});

describe('continuity', () => {
	it('seeds a new call with open tasks and recent lines from the log', async () => {
		const at = '2026-12-12T09:00:00.000Z';
		const t = setup({
			initialLog: [
				{ at, lineId: 'cos', kind: 'utterance', role: 'user', text: 'Start en agent i prosjekt A' },
				{ at, lineId: 'cos', kind: 'utterance', role: 'assistant', text: 'Sendt videre.' },
				{ at, lineId: 'cos', kind: 'delegation', delegationId: 'old', text: 'Start en agent i prosjekt A' },
			],
		});
		const d = await t.connect();
		await t.call(d);
		expect(t.voice.last().request.seed).toEqual([
			{ role: 'developer', text: '[OPPGAVE] Start en agent i prosjekt A' },
			{ role: 'user', text: 'Start en agent i prosjekt A' },
			{ role: 'assistant', text: 'Sendt videre.' },
		]);
	});
});
