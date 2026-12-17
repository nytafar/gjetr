import { clientMessage, fakeClock, linkPair, type ClientBody, type Device, type HostMessage } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import type { LineInfo } from '@gjetr-live/protocol';
import { combineFeatures, createLiveEngine, DEFAULT_POLICY, mediatedProvider, promptVars, type EngineConfig, type LiveProvider, type FeatureLink, type Features, type LogEntry, type PromptVars, type Targets } from '../src/index.ts';
import { ECHO_LINES, echoTargets, fakeTargets, fakeVoiceProvider, memoryLineStore } from '../src/testing/index.ts';

const settle = async () => {
	for (let i = 0; i < 5; i++) {
		await new Promise((r) => setTimeout(r, 0));
	}
};

const OFFER = { kind: 'webrtc' as const, sdp: 'v=0 offer' };

function setup(opts: { provider?: (line: LineInfo) => LiveProvider | undefined; targets?: Targets; initialLog?: LogEntry[]; prompts?: EngineConfig['prompts']; features?: Features; report?: (level: 'info' | 'warn' | 'error', msg: string) => void; promptVars?: () => PromptVars } = {}) {
	const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
	const voice = fakeVoiceProvider();
	const targets = opts.targets ?? fakeTargets();
	const store = memoryLineStore(opts.initialLog);
	const config: EngineConfig = {
		host: { id: 'h1', name: 'test-host', version: '0.0.0' },
		prompts: opts.prompts ?? { cos: 'COS-PROMPT', session: 'SESSION-PROMPT' },
		policy: DEFAULT_POLICY,
	};
	const engine = createLiveEngine({ voice, targets, store, clock, config, ...(opts.features ? { features: opts.features } : {}), ...(opts.report ? { report: opts.report } : {}), ...(opts.promptVars ? { promptVars: opts.promptVars } : {}), ...(opts.provider ? { provider: opts.provider } : {}) });

	async function connect(id = 'phone-1', kind: Device['kind'] = 'phone', features?: string[]) {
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
		await send({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, ...(features ? { features } : {}) });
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

describe('features (design 04)', () => {
	function recorder() {
		const log: string[] = [];
		const links: FeatureLink[] = [];
		const features: Features = {
			offered: () => ['workspace', 'term'],
			open(link) {
				links.push(link);
				log.push(`open ${[...link.features].join(',')}`);
				link.send({ t: 'ack', reqId: 'opened' });
				return {
					message: (m) => log.push(`message ${m.t}`),
					binary: (d) => { log.push(`binary ${d.length}`); link.sendBinary(d); },
					close: () => log.push('close'),
				};
			},
		};
		return { log, links, features };
	}

	it('turns on what was asked and offered, right after the welcome', async () => {
		const r = recorder();
		const t = setup({ features: r.features });
		const d = await t.connect('phone-1', 'phone', ['workspace', 'session', 'term']);
		expect(d.inbox.map((m) => m.t)).toEqual(['welcome', 'ack']);
		expect(d.of('welcome')[0]!.features).toEqual(['workspace', 'term']);
		expect(r.log).toEqual(['open workspace,term']);
	});

	it('routes feature messages and binary frames to the session, and closes it with the link', async () => {
		const r = recorder();
		const t = setup({ features: r.features });
		const d = await t.connect('phone-1', 'phone', ['term']);
		const got: number[] = [];
		d.client.onBinary((b) => got.push(b.length));
		await d.send({ t: 'term.attach', reqId: 'r1', addr: 't7', cols: 50, rows: 20, observe: false });
		d.client.sendBinary(new Uint8Array([1, 0, 0, 0, 0, 97]));
		await settle();
		expect(r.log).toEqual(['open term', 'message term.attach', 'binary 6']);
		expect(got).toEqual([6]);
		d.client.close();
		await settle();
		expect(r.log.at(-1)).toBe('close');
	});

	it('leaves clients that ask for nothing as before, and refuses feature messages from them', async () => {
		const r = recorder();
		const t = setup({ features: r.features });
		const d = await t.connect();
		expect(d.of('welcome')[0]!.features).toBeUndefined();
		await d.send({ t: 'term.mark', reqId: 'r9', addr: 't7', pinned: true });
		expect(d.of('error')[0]).toMatchObject({ code: 'feature-off', reqId: 'r9' });
		expect(r.log).toEqual([]);
	});
});

describe('combineFeatures (design 10, 1.5)', () => {
	function part(name: string, offered: string[], log: string[], opts: { throws?: boolean } = {}): Features {
		return {
			offered: () => offered,
			open(link) {
				if (opts.throws) throw new Error(`${name} is broken`);
				log.push(`${name} open ${[...link.features].join(',')}`);
				return {
					message: (m) => log.push(`${name} message ${m.t}`),
					binary: (d) => log.push(`${name} binary ${d.length}`),
					close: () => log.push(`${name} close`),
				};
			},
		};
	}

	it('hands a protocol 3 session subscription to the part that follows sessions, and ends it when none does', () => {
		const log: string[] = [];
		const sessions: Features = {
			offered: () => ['session'],
			open: () => ({ message() {}, binary() {}, close() {}, sub: (n, addr, epoch, rev) => log.push(`sub ${n} ${addr} ${epoch} ${rev}`), unsub: (n) => log.push(`unsub ${n}`) }),
		};
		const v3 = { sub() {}, rep() {}, end: (n: number, code: string) => log.push(`end ${n} ${code}`) };
		const link = (features: string[]) => ({ device: { id: 'd', kind: 'phone', name: 'p' }, features: new Set(features), send() {}, sendBinary() {}, v3 }) as unknown as FeatureLink;
		const both = combineFeatures([part('usage', ['usage'], []), sessions]).open(link(['usage', 'session']));
		both.sub!(3, 't1', 'e', 4);
		both.unsub!(3);
		const none = combineFeatures([part('usage', ['usage'], [])]).open(link(['usage']));
		none.sub!(5, 't1');
		expect(log).toEqual(['sub 3 t1 e 4', 'unsub 3', 'end 5 unsupported']);
	});

	it('offers the union, and opens for a link only the parts that offer a feature it turned on', async () => {
		const log: string[] = [];
		const t = setup({ features: combineFeatures([part('herdr', ['workspace', 'term'], log), part('usage', ['usage'], log)]) });
		const both = await t.connect('phone-1', 'phone', ['workspace', 'usage', 'park']);
		expect(both.of('welcome')[0]!.features).toEqual(['workspace', 'usage', 'park']);
		expect(log).toEqual(['herdr open workspace,usage,park', 'usage open workspace,usage,park']);
		await both.send({ t: 'workspace.sync' });
		both.client.sendBinary(new Uint8Array([1, 0, 0, 0, 0, 97]));
		await settle();
		expect(log.slice(2)).toEqual(['herdr message workspace.sync', 'usage message workspace.sync', 'herdr binary 6', 'usage binary 6']);
		log.length = 0;
		const usageOnly = await t.connect('phone-2', 'phone', ['usage']);
		expect(usageOnly.of('welcome')[0]!.features).toEqual(['usage']);
		expect(log).toEqual(['usage open usage']);
		usageOnly.client.close();
		await settle();
		expect(log.at(-1)).toBe('usage close');
	});

	it('leaves out a part that throws in open, and the others still open', async () => {
		const log: string[] = [];
		const warnings: string[] = [];
		const t = setup({ features: combineFeatures([part('herdr', ['workspace'], log, { throws: true }), part('usage', ['usage'], log)], (_l, m) => warnings.push(m)) });
		const d = await t.connect('phone-1', 'phone', ['workspace', 'usage']);
		expect(d.of('welcome')[0]!.features).toEqual(['workspace', 'usage']);
		expect(log).toEqual(['usage open workspace,usage']);
		expect(warnings).toEqual(['a feature part failed to open for phone-1: herdr is broken']);
	});

	it('works with no herdr on the host: a null part is skipped', async () => {
		const log: string[] = [];
		const t = setup({ features: combineFeatures([null, part('usage', ['usage'], log), undefined]) });
		const d = await t.connect('phone-1', 'phone', ['workspace', 'usage']);
		expect(d.of('welcome')[0]!.features).toEqual(['usage']);
		expect(log).toEqual(['usage open usage']);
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
		t.voice.last().user('how many ter', false);
		t.voice.last().user('How many terminals are running?');
		await settle();
		const utts = t.store.all.filter((e) => e.kind === 'utterance');
		expect(utts).toEqual([expect.objectContaining({ role: 'user', text: 'How many terminals are running?', callId: 'c1' })]);
		const evs = other.of('event').map((e) => e.event);
		expect(evs).toEqual([
			{ type: 'transcript', role: 'user', text: 'how many ter', final: false },
			{ type: 'transcript', role: 'user', text: 'How many terminals are running?', final: true },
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

describe('line providers (design 09)', () => {
	it('gives a line its own provider for the call and the work, and folds a merged request into the later one', async () => {
		const sessionVoice = fakeVoiceProvider();
		const sessionWork = fakeTargets();
		const own = { ...mediatedProvider(sessionVoice, sessionWork), id: 'codex-session' };
		const ft = fakeTargets();
		const t = setup({ targets: ft, provider: (line) => (line.id === 'echo' ? own : undefined) });
		const d = await t.connect();
		await t.call(d, 'c1', 'echo');
		expect(t.voice.sessions).toHaveLength(0);
		const v = sessionVoice.last();
		v.handoff('h1', 'Count the files');
		await settle();
		v.handoff('h2', 'And the terminals');
		await settle();
		expect(ft.requests).toEqual([]);
		expect(sessionWork.requests.map((r) => r.req.id)).toEqual(['h1', 'h2']);
		sessionWork.push('h1', { type: 'progress', text: 'Counting.' });
		sessionWork.push('h1', { type: 'merged', into: 'h2' });
		sessionWork.push('h2', { type: 'result', text: 'Eight files, three terminals.', status: 'ok', final: true });
		await settle();
		for (let i = 0; i < 3; i++) {
			t.clock.advance(DEFAULT_POLICY.maxHoldMs);
			await settle();
		}
		expect(v.said).toEqual(['Eight files, three terminals.']);
		const log = t.store.all.filter((e) => e.lineId === 'echo');
		expect(log.filter((e) => e.kind === 'joined')).toMatchObject([{ delegationId: 'h1', joins: 'h2' }]);
		const finals = d.of('event').map((e) => e.event).filter((e) => e.type === 'delegation' && e.state === 'done');
		expect(finals).toHaveLength(2);
		expect(finals).toEqual(expect.arrayContaining([
			{ type: 'delegation', delegationId: 'h1', state: 'done' },
			{ type: 'delegation', delegationId: 'h2', state: 'done', text: 'Eight files, three terminals.' },
		]));
		// Neither is left open or unheard.
		const line = d.of('lines').at(-1)?.lines.find((l) => l.id === 'echo');
		if (line) expect(line.unheard).toBe(0);
	});

	it('uses the mediated provider for the other lines', async () => {
		const sessionVoice = fakeVoiceProvider();
		const own = { ...mediatedProvider(sessionVoice, fakeTargets()), id: 'codex-session' };
		const t = setup({ provider: (line) => (line.id === 'echo' ? own : undefined) });
		const d = await t.connect();
		await t.call(d, 'c1', 'cos');
		expect(sessionVoice.sessions).toHaveLength(0);
		expect(t.voice.sessions).toHaveLength(1);
		expect(t.voice.sessions[0]!.request.lineId).toBe('cos');
	});
});

describe('delegation and speech', () => {
	it('carries the outcome a target reports to clients and the history, and speaks it before the text', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'Tell api to continue');
		v.handoff('h2', 'How is ios doing');
		v.handoff('h3', 'Start a new session');
		await settle();
		ft.push('h1', { type: 'result', text: 'api got the message.', status: 'ok', final: true, outcome: 'sent' });
		ft.push('h2', { type: 'result', text: 'Which ios session?', status: 'question', final: true, outcome: 'waiting' });
		ft.push('h3', { type: 'result', text: 'hc did not answer.', status: 'ok', final: true, outcome: 'failed' });
		await settle();
		const finals = d.of('event').map((e) => e.event).filter((e) => e.type === 'delegation' && e.state !== 'sent' && e.state !== 'working');
		expect(finals).toEqual([
			{ type: 'delegation', delegationId: 'h1', state: 'done', text: 'api got the message.', outcome: 'sent' },
			{ type: 'delegation', delegationId: 'h2', state: 'question', text: 'Which ios session?', outcome: 'waiting' },
			{ type: 'delegation', delegationId: 'h3', state: 'failed', text: 'hc did not answer.', outcome: 'failed' },
		]);
		for (let i = 0; i < 6; i++) {
			t.clock.advance(DEFAULT_POLICY.maxHoldMs);
			await settle();
		}
		// The voice gets the outcome as a word first and says it in its own language; clients get it as a field.
		expect(v.said).toEqual(['Sent. api got the message.', 'Waiting on you. Which ios session?', 'Failed. hc did not answer.']);
		await d.send({ t: 'line.history', reqId: 'r1', lineId: 'cos' });
		expect(d.of('line.history')[0]!.items.filter((i) => i.kind === 'result').map((i) => [i.delegationId, i.outcome])).toEqual([['h1', 'sent'], ['h2', 'waiting'], ['h3', 'failed']]);
	});

	it('routes a handoff to the line target once and speaks the answer when quiet', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'Tell terminaler');
		v.handoff('h1', 'Tell terminaler');
		await settle();
		expect(ft.requests).toEqual([{ lineId: 'cos', req: { id: 'h1', text: 'Tell terminaler', via: 'call' } }]);
		// user still talking when the answer arrives: nothing said yet
		v.user('and one more thing', false);
		ft.push('h1', { type: 'accepted' });
		ft.push('h1', { type: 'result', text: 'Three terminals are running.', status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual([]);
		t.clock.advance(DEFAULT_POLICY.quietMs + 10);
		await settle();
		expect(v.said).toEqual(['Three terminals are running.']);
		expect(t.store.all.map((e) => e.kind)).toEqual(['call-start', 'handoff', 'delegation', 'handoff', 'result', 'speak', 'said']);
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
		v.user('a and b');
		await settle();
		ft.push('h1', { type: 'result', text: 'First answer.', status: 'ok', final: true });
		ft.push('h2', { type: 'result', text: 'Second answer.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(v.said).toEqual(['First answer.']);
		t.clock.advance(Math.ceil(('First answer.'.length / DEFAULT_POLICY.charsPerSec) * 1000) + 1000);
		await settle();
		expect(v.said).toEqual(['First answer.', 'Second answer.']);
	});

	it('shapes answers: code removed', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'vis koden');
		await settle();
		ft.push('h1', { type: 'result', text: 'Here it is:\n```ts\nconst x = 1;\n```\nThat was all.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(v.said).toEqual(['Here it is: (code left out, see the session) That was all.']);
	});

	it('an answer with no open call becomes unheard and raises attention, then is spoken on the next call', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		t.voice.last().handoff('h1', 'Look into project A');
		await settle();
		await d.send({ t: 'call.end', callId: 'c1' });
		ft.push('h1', { type: 'result', text: 'Project A is green.', status: 'ok', final: true });
		await settle();
		const att = d.of('event').map((e) => e.event).find((e) => e.type === 'attention');
		expect(att).toMatchObject({ kind: 'result-waiting', delegationId: 'h1' });
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(1);

		await t.call(d, 'c2');
		const v2 = t.voice.last();
		// seed does not contain the unheard answer, but has the open history
		expect(v2.request.seed.some((s) => s.text.includes('green'))).toBe(false);
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v2.said).toEqual(['Project A is green.']);
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(0);
	});

	it('keeps the call open while a delegation is pending', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		t.voice.last().handoff('h1', 'long job');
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
		ft.push('h1', { type: 'failed', message: 'CoS does not answer' });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(t.voice.last().said).toEqual(['Failed: CoS does not answer']);
	});

	it('line.send dispatches text like a spoken handoff', async () => {
		const t = setup({ targets: echoTargets() });
		const d = await t.connect();
		await d.send({ t: 'line.send', lineId: 'echo', delegationId: 'd1', text: 'hello' });
		const evs = d.of('event').map((e) => e.event);
		expect(evs).toContainEqual({ type: 'delegation', delegationId: 'd1', state: 'done', text: 'You said: hello' });
		// The asker got the answer as text: no attention, not unheard on the next call.
		expect(evs.some((e) => e.type === 'attention')).toBe(false);
		expect(t.store.all.at(-1)).toMatchObject({ kind: 'said', delegationId: 'd1' });
	});

	it('tells the target a line.send was typed, also during a call on the line', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await d.send({ t: 'line.send', lineId: 'cos', delegationId: 'd1', text: 'hello' });
		await t.call(d);
		await d.send({ t: 'line.send', lineId: 'cos', delegationId: 'd2', text: 'and then' });
		expect(ft.requests.map((r) => r.req)).toEqual([{ id: 'd1', text: 'hello', via: 'text' }, { id: 'd2', text: 'and then', via: 'text' }]);
	});

	it('line.send during a call on that line is spoken on the call', async () => {
		const t = setup({ targets: echoTargets() });
		const d = await t.connect();
		await t.call(d, 'c1', 'echo');
		await d.send({ t: 'line.send', lineId: 'echo', delegationId: 'd1', text: 'hello' });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(t.voice.last().said).toEqual(['You said: hello']);
	});
});

describe('repeated handoffs', () => {
	it('a handoff repeating a running request joins it: one target turn, one answer spoken, the repeats logged', async () => {
		const ft = fakeTargets();
		const reports: string[] = [];
		const t = setup({ targets: ft, report: (_l, m) => reports.push(m) });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'Check the session that copies the phone');
		v.handoff('h2', 'check the session that copies the phone.');
		v.handoff('h3', ' Check the session, that copies the phone ');
		await settle();
		expect(ft.requests.map((r) => r.req.id)).toEqual(['h1']);
		ft.push('h1', { type: 'result', text: 'The copy has stopped.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		expect(v.said).toEqual(['The copy has stopped.']);
		expect(t.store.all.filter((e) => e.kind === 'joined')).toEqual([
			expect.objectContaining({ delegationId: 'h2', joins: 'h1', callId: 'c1' }),
			expect.objectContaining({ delegationId: 'h3', joins: 'h1', callId: 'c1' }),
		]);
		expect(reports.filter((m) => m.includes('joins h1'))).toHaveLength(2);
		// Only the request itself is a delegation clients see.
		const sent = d.of('event').map((e) => e.event).filter((e) => e.type === 'delegation' && e.state === 'sent');
		expect(sent).toHaveLength(1);
	});

	it(`joins within ${DEFAULT_POLICY.handoffJoinMs / 1000} s after the request finished, not later`, async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'How many terminals are running?');
		await settle();
		ft.push('h1', { type: 'result', text: 'Three.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.handoffJoinMs - 1000);
		v.handoff('h2', 'How many terminals are running');
		await settle();
		expect(ft.requests.map((r) => r.req.id)).toEqual(['h1']);
		t.clock.advance(2000);
		v.handoff('h3', 'How many terminals are running?');
		await settle();
		expect(ft.requests.map((r) => r.req.id)).toEqual(['h1', 'h3']);
	});

	it('traces each handoff as it arrives and each appendSpeech as it is sent, by id and without text', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'Check the session');
		v.handoff('h1', 'Check the session'); // the same id again: traced, nothing else
		v.handoff('h2', 'check the session');
		await settle();
		ft.push('h1', { type: 'result', text: 'The session is waiting.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.quietMs);
		await settle();
		const trace = t.store.all.filter((e) => e.kind === 'handoff' || e.kind === 'speak');
		expect(trace.map((e) => [e.kind, e.delegationId])).toEqual([['handoff', 'h1'], ['handoff', 'h1'], ['handoff', 'h2'], ['speak', 'h1']]);
		for (const e of trace) {
			expect(e.text).toBeUndefined();
			expect(e.callId).toBe('c1');
		}
		// The speak entry comes before the said entry of the same result.
		const kinds = t.store.all.filter((e) => e.delegationId === 'h1').map((e) => e.kind);
		expect(kinds.indexOf('speak')).toBeLessThan(kinds.indexOf('said'));
	});

	it('does not merge a different request, nor the same words on another call', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d, 'c1');
		t.voice.last().handoff('h1', 'Check the session');
		t.voice.last().handoff('h2', 'Start the session');
		await settle();
		await t.call(d, 'c2');
		t.voice.last().handoff('h3', 'Check the session');
		await settle();
		expect(ft.requests.map((r) => r.req.id)).toEqual(['h1', 'h2', 'h3']);
	});
});

describe('the speech queue does not replay', () => {
	const at = (s: number) => new Date(Date.parse('2026-12-12T09:00:00Z') + s * 1000).toISOString();
	const said = (t: ReturnType<typeof setup>) => t.store.all.filter((e) => e.kind === 'said').map((e) => e.delegationId);

	it('speaks only the newest of several results for the same request, and counts the older ones heard with it', async () => {
		const log: LogEntry[] = [];
		const results: Array<[string, string, string]> = [['d1', 'Check the session', 'The session is waiting.'], ['d2', 'check the session.', 'The session is still waiting.'], ['d4', 'Check CI', 'CI is green.'], ['d3', 'Check the session', 'The session is copying again.']];
		results.forEach(([id, ask, answer], i) => {
			log.push({ at: at(i * 2), lineId: 'cos', kind: 'delegation', delegationId: id, text: ask });
			log.push({ at: at(i * 2 + 1), lineId: 'cos', kind: 'result', delegationId: id, text: answer, status: 'ok' });
		});
		const t = setup({ initialLog: log });
		const d = await t.connect();
		await t.call(d);
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 4);
		await settle();
		expect(t.voice.last().said).toEqual(['CI is green.', 'The session is copying again.']);
		expect(said(t).sort()).toEqual(['d1', 'd2', 'd3', 'd4']);
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(0);
	});

	it('does not speak a result that nearly repeats what was said in the last minute, and counts it heard', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'check the tests');
		await settle();
		ft.push('h1', { type: 'result', text: 'The tests are green, all of them.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		v.handoff('h2', 'and the tests in the app?');
		await settle();
		ft.push('h2', { type: 'result', text: 'The tests are green all of them!', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v.said).toEqual(['The tests are green, all of them.']);
		expect(said(t)).toEqual(['h1', 'h2']);
		// A minute later the same words are news again.
		t.clock.advance(DEFAULT_POLICY.repeatWindowMs);
		v.handoff('h3', 'check the tests once more');
		await settle();
		ft.push('h3', { type: 'result', text: 'The tests are green, all of them.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v.said).toEqual(['The tests are green, all of them.', 'The tests are green, all of them.']);
	});

	it('also counts what the voice said itself', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'check the tests');
		v.assistant('The tests are green, all of them.');
		await settle();
		ft.push('h1', { type: 'result', text: 'The tests are green all of them.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v.said).toEqual([]);
		expect(said(t)).toEqual(['h1']);
	});

	it('once the user has moved on to a new request, results for older ones are not spoken; they stay unheard', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'check the session');
		v.user('check the session');
		await settle();
		// The answer comes while they are talking again, so it waits in the queue...
		v.user('no, send it a message', false);
		ft.push('h1', { type: 'result', text: 'The session is waiting.', status: 'ok', final: true });
		await settle();
		expect(v.said).toEqual([]);
		// ...and their new request makes it stale.
		v.handoff('h2', 'no, send it a message');
		v.user('no, send it a message');
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 2);
		await settle();
		expect(v.said).toEqual([]);
		// Taking the call off hold does not bring it back either.
		await d.send({ t: 'call.state', callId: 'c1', held: true });
		await d.send({ t: 'call.state', callId: 'c1', held: false });
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 2);
		await settle();
		expect(v.said).toEqual([]);
		ft.push('h2', { type: 'result', text: 'The message is sent.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v.said).toEqual(['The message is sent.']);
		expect(said(t)).toEqual(['h2']);
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(1);
		await d.send({ t: 'line.history', reqId: 'r1', lineId: 'cos' });
		expect(d.of('line.history')[0]!.items.filter((i) => i.kind === 'result')).toEqual([
			expect.objectContaining({ delegationId: 'h1', text: 'The session is waiting.', unheard: true }),
			expect.objectContaining({ delegationId: 'h2', text: 'The message is sent.' }),
		]);
	});

	it('two requests in one breath are both answered', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.user('check CI and the disk', false);
		v.handoff('h1', 'check CI');
		v.handoff('h2', 'check the disk');
		await settle();
		ft.push('h2', { type: 'result', text: 'The disk is full.', status: 'ok', final: true });
		ft.push('h1', { type: 'result', text: 'CI is green.', status: 'ok', final: true });
		await settle();
		for (let i = 0; i < 4; i++) {
			t.clock.advance(DEFAULT_POLICY.maxHoldMs);
			await settle();
		}
		expect(v.said).toEqual(['The disk is full.', 'CI is green.']);
	});
});

describe('instructions', () => {
	it('fills in the line title for a session line, and the user and language (default: the user, English)', async () => {
		const t = setup({ targets: fakeTargets([{ id: 'hc:t1', kind: 'session', title: 'gjetr-review', state: 'idle', unheard: 0 }]), prompts: { cos: 'COS', session: 'You are the voice of {{user}}\'s {{line}}. {{User}} speaks {{language}}.' } });
		const d = await t.connect();
		await t.call(d, 'c1', 'hc:t1');
		expect(t.voice.last().request.instructions).toBe('You are the voice of the user\'s gjetr-review. The user speaks English.');
	});

	it('takes the user and the language from promptVars, as the host has them now', async () => {
		let language = 'nb';
		const t = setup({ prompts: { cos: 'Speak {{language}} to {{user}}. {{unknown}} stays.', session: 'S' }, promptVars: () => promptVars({ name: 'Kari' }, language) });
		const d = await t.connect();
		await t.call(d, 'c1');
		expect(t.voice.last().request.instructions).toBe('Speak Norwegian Bokmål to Kari. {{unknown}} stays.');
		await d.send({ t: 'call.end', callId: 'c1' });
		language = 'de';
		await t.call(d, 'c2');
		expect(t.voice.last().request.instructions).toBe('Speak German to Kari. {{unknown}} stays.');
	});
});

describe('continuity', () => {
	it('seeds a new call with one background item: what was said before, what the voice said, what is open', async () => {
		const at = '2026-12-12T09:00:00.000Z';
		const t = setup({
			initialLog: [
				{ at, lineId: 'cos', kind: 'utterance', role: 'user', text: 'Start an agent in project A' },
				{ at, lineId: 'cos', kind: 'utterance', role: 'assistant', text: 'Handed on.' },
				{ at, lineId: 'cos', kind: 'delegation', delegationId: 'old', text: 'Start an agent in project A' },
			],
		});
		const d = await t.connect();
		await t.call(d);
		expect(t.voice.last().request.seed).toEqual([{
			role: 'developer',
			text: 'From the previous call (background, not new requests): "Start an agent in project A"\n'
				+ 'Already said: "Handed on."\n'
				+ 'Still open: "Start an agent in project A"',
		}]);
	});
});

describe('hold', () => {
	it('a held call speaks nothing; results wait as unheard and are spoken when taken off hold', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'check the tests');
		await settle();
		await d.send({ t: 'call.state', callId: 'c1', held: true });
		ft.push('h1', { type: 'result', text: 'The tests are green.', status: 'ok', final: true });
		await settle();
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 2);
		await settle();
		expect(v.said).toEqual([]);
		expect(d.of('event').map((e) => e.event)).toContainEqual(expect.objectContaining({ type: 'attention', delegationId: 'h1' }));
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(1);
		expect(d.of('call.ended')).toHaveLength(0);

		await d.send({ t: 'call.state', callId: 'c1', held: false });
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(v.said).toEqual(['The tests are green.']);
		expect(d.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(0);
	});

	it('stops speaking queued chunks when put on hold, and the idle limit still applies', async () => {
		const ft = fakeTargets();
		const t = setup({ targets: ft });
		const d = await t.connect();
		await t.call(d);
		const v = t.voice.last();
		v.handoff('h1', 'x');
		v.user('while we wait', false);
		await settle();
		ft.push('h1', { type: 'result', text: 'Svaret.', status: 'ok', final: true });
		await settle();
		await d.send({ t: 'call.state', callId: 'c1', held: true });
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 2);
		await settle();
		expect(v.said).toEqual([]);
		t.clock.advance(DEFAULT_POLICY.idleCloseMs);
		await settle();
		expect(d.of('call.ended')[0]).toMatchObject({ reason: 'idle' });
		expect(t.store.all.some((e) => e.kind === 'said')).toBe(false);
	});
});

describe('line.history and line.heard', () => {
	const at = (s: number) => new Date(Date.parse('2026-12-12T09:00:00Z') + s * 1000).toISOString();
	const log: LogEntry[] = [
		{ at: at(0), lineId: 'cos', kind: 'call-start', callId: 'c0' },
		{ at: at(1), lineId: 'cos', kind: 'utterance', role: 'user', text: 'Tell terminalene' },
		{ at: at(2), lineId: 'cos', kind: 'utterance', role: 'assistant', text: 'I am asking.' },
		{ at: at(3), lineId: 'cos', kind: 'delegation', delegationId: 'd1', text: 'Tell terminalene' },
		{ at: at(4), lineId: 'cos', kind: 'progress', delegationId: 'd1', text: 'jobber' },
		{ at: at(5), lineId: 'cos', kind: 'result', delegationId: 'd1', text: '114.', status: 'ok' },
		{ at: at(6), lineId: 'cos', kind: 'said', delegationId: 'd1' },
		{ at: at(7), lineId: 'cos', kind: 'call-end', callId: 'c0', status: 'hangup' },
		{ at: at(8), lineId: 'cos', kind: 'delegation', delegationId: 'd2', text: 'Check CI' },
		{ at: at(9), lineId: 'cos', kind: 'result', delegationId: 'd2', text: 'CI is green.', status: 'ok' },
		{ at: at(10), lineId: 'cos', kind: 'delegation', delegationId: 'd3', text: 'Check disk' },
		{ at: at(11), lineId: 'cos', kind: 'result', delegationId: 'd3', text: 'The disk is full.', status: 'ok' },
	];

	it('answers line.history with the log, oldest first, unheard results marked', async () => {
		const t = setup({ initialLog: log });
		const d = await t.connect();
		await d.send({ t: 'line.history', reqId: 'r1', lineId: 'cos' });
		expect(d.of('line.history')).toEqual([{
			v: 1, t: 'line.history', reqId: 'r1', lineId: 'cos', items: [
				{ at: at(1), kind: 'said', text: 'Tell terminalene' },
				{ at: at(2), kind: 'heard', text: 'I am asking.' },
				{ at: at(3), kind: 'delegation', text: 'Tell terminalene', delegationId: 'd1' },
				{ at: at(5), kind: 'result', text: '114.', delegationId: 'd1' },
				{ at: at(8), kind: 'delegation', text: 'Check CI', delegationId: 'd2' },
				{ at: at(9), kind: 'result', text: 'CI is green.', delegationId: 'd2', unheard: true },
				{ at: at(10), kind: 'delegation', text: 'Check disk', delegationId: 'd3' },
				{ at: at(11), kind: 'result', text: 'The disk is full.', delegationId: 'd3', unheard: true },
			],
		}]);
		await d.send({ t: 'line.history', reqId: 'r2', lineId: 'cos', limit: 2 });
		expect(d.of('line.history')[1]!.items.map((i) => i.at)).toEqual([at(10), at(11)]);
	});

	it('answers an unknown line with an error carrying the reqId', async () => {
		const t = setup();
		const d = await t.connect();
		await d.send({ t: 'line.history', reqId: 'r1', lineId: 'nope' });
		expect(d.of('error')).toEqual([{ v: 1, t: 'error', reqId: 'r1', code: 'unknown-line', message: 'no line nope', fatal: false }]);
	});

	it('line.heard marks results heard: unheard drops, and the next call does not speak them', async () => {
		const t = setup({ initialLog: log });
		const d = await t.connect();
		const other = await t.connect('watch-1', 'watch');
		expect(d.of('welcome')[0]!.snapshot.lines.find((l) => l.id === 'cos')!.unheard).toBe(2);
		await d.send({ t: 'line.heard', lineId: 'cos', delegationIds: ['d2', 'd1', 'unknown'] });
		expect(other.of('lines').at(-1)!.lines.find((l) => l.id === 'cos')!.unheard).toBe(1);
		expect(t.store.all.filter((e) => e.kind === 'said').map((e) => e.delegationId)).toEqual(['d1', 'd2']);
		await t.call(d);
		t.clock.advance(DEFAULT_POLICY.maxHoldMs);
		await settle();
		expect(t.voice.last().said).toEqual(['The disk is full.']);
	});

	it('line.heard during a call drops the result from the speech queue', async () => {
		const t = setup({ initialLog: log });
		const d = await t.connect();
		await t.call(d);
		// The first is spoken at once on connect; the second waits for it to finish.
		expect(t.voice.last().said).toEqual(['CI is green.']);
		await d.send({ t: 'line.heard', lineId: 'cos', delegationIds: ['d3'] });
		t.clock.advance(DEFAULT_POLICY.maxHoldMs * 3);
		await settle();
		expect(t.voice.last().said).toEqual(['CI is green.']);
		expect(t.store.all.filter((e) => e.kind === 'said').map((e) => e.delegationId)).toEqual(['d1', 'd2', 'd3']);
	});
});

describe('lines stay fresh', () => {
	it('broadcasts lines when the targets report a real change, debounced; no sync needed', async () => {
		const lines: LineInfo[] = [...ECHO_LINES, { id: 'hc:t1', kind: 'session', title: 'gjetr', state: 'idle', unheard: 0, activity: 'idle', where: 'a' }];
		let fire: (() => void) | null = null;
		let lists = 0;
		let unwatched = false;
		const targets: Targets = {
			...fakeTargets(),
			list: async () => (lists++, lines.map((l) => ({ ...l }))),
			watch: (h) => ((fire = h), () => void (unwatched = true)),
		};
		const t = setup({ targets });
		const d = await t.connect();
		const before = lists;
		// A burst of events becomes one look at the lines.
		fire!();
		fire!();
		fire!();
		t.clock.advance(300);
		await settle();
		expect(lists).toBe(before + 1);
		expect(d.of('lines')).toHaveLength(0); // nothing changed: nothing sent
		lines[2] = { ...lines[2]!, activity: 'working', state: 'working', where: 'b' };
		fire!();
		t.clock.advance(300);
		await settle();
		expect(d.of('lines')).toHaveLength(1);
		expect(d.of('lines')[0]!.lines.find((l) => l.id === 'hc:t1')).toMatchObject({ activity: 'working', where: 'b' });
		await t.engine.shutdown();
		expect(unwatched).toBe(true);
	});

	it('does not list targets for a change while no client is connected', async () => {
		let fire: (() => void) | null = null;
		let lists = 0;
		const targets: Targets = { ...fakeTargets(), list: async () => (lists++, ECHO_LINES.map((l) => ({ ...l }))), watch: (h) => ((fire = h), () => {}) };
		const t = setup({ targets });
		fire!();
		t.clock.advance(300);
		await settle();
		expect(lists).toBe(0);
	});
});

describe('line.read', () => {
	const terminal: LineInfo = { id: 'hc:t1', kind: 'session', title: 'gjetr', state: 'idle', unheard: 0 };

	it('answers with the terminal screen from the targets', async () => {
		const ft = fakeTargets([...ECHO_LINES, terminal]);
		const reads: Array<[string, number]> = [];
		const t = setup({ targets: { ...ft, read: async (lineId, lines) => (reads.push([lineId, lines]), 'skjerm\n') } });
		const d = await t.connect();
		await d.send({ t: 'line.read', reqId: 'r1', lineId: 'hc:t1' });
		await d.send({ t: 'line.read', reqId: 'r2', lineId: 'hc:t1', lines: 50 });
		expect(reads).toEqual([['hc:t1', 200], ['hc:t1', 50]]);
		expect(d.of('line.screen')).toEqual([
			{ v: 1, t: 'line.screen', reqId: 'r1', lineId: 'hc:t1', text: 'skjerm\n', at: '2026-12-12T10:00:00.000Z' },
			{ v: 1, t: 'line.screen', reqId: 'r2', lineId: 'hc:t1', text: 'skjerm\n', at: '2026-12-12T10:00:00.000Z' },
		]);
	});

	it('CoS is not a terminal; a failing read is an error with the reqId', async () => {
		const ft = fakeTargets([...ECHO_LINES, terminal]);
		const t = setup({ targets: { ...ft, read: async () => { throw new Error('hc read: no such terminal'); } } });
		const d = await t.connect();
		await d.send({ t: 'line.read', reqId: 'r1', lineId: 'cos' });
		await d.send({ t: 'line.read', reqId: 'r2', lineId: 'hc:t1' });
		await d.send({ t: 'line.read', reqId: 'r3', lineId: 'nope' });
		expect(d.of('error').map((e) => [e.reqId, e.code, e.fatal])).toEqual([['r1', 'not-a-terminal', false], ['r2', 'read-failed', false], ['r3', 'unknown-line', false]]);
	});
});
