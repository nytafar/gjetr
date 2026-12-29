import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import type { SessionChange } from '@plugin/native/sessionModel';
import type { SessionPatch3, Turn3 } from '@gjetr/protocol/v3';
import { BridgeClient, parseAppMessage, type AppMessage, type BridgePort, type PageMessage } from './bridge';
import { askSession, HostQueue, LiveSenders, LiveSession, loadEarlier, nativeQueueOn, type SessionRequest } from './live';
import { CASE_EPOCH, caseSnap } from './testing/fixtures';
import { mergeChanges, onlyAppends } from './live';
import type { FrameClock } from '../oncePerFrame';
import { atOnce, handFrames } from '../testing/frames';

const BRIDGE = join(import.meta.dirname, '../../../../fixtures/bridge');

/** The app's end, in a test: what the page posted, and a way to answer. */
class FakeApp implements BridgePort {
	onmessage: ((event: { data: unknown }) => void) | null = null;
	readonly posted: PageMessage[] = [];
	/** Answers each request as it comes: a reply, or nothing to leave it waiting. */
	answer: (m: PageMessage & { id: string }) => AppMessage | null = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true });
	postMessage(message: string): void {
		const m = JSON.parse(message) as PageMessage;
		this.posted.push(m);
		if ('id' in m) {
			const reply = this.answer(m);
			if (reply) queueMicrotask(() => this.send(reply));
		}
	}
	send(m: AppMessage): void {
		this.onmessage?.({ data: JSON.stringify(m) });
	}
}

function setup(name: string, attention: 'idle' | 'working' | 'blocked' | 'done' = 'idle', clock: FrameClock = atOnce) {
	const app = new FakeApp();
	const model = new LiveSession({ claude: CLAUDE_FORMAT, codex: CODEX_VOCABULARY }, clock);
	const bridge = new BridgeClient(app, (m) => model.receive(m), 200);
	model.onResync = () => bridge.post({ v: 1, t: 'resync' });
	const ask = askSession(bridge, model);
	const senders = new LiveSenders(ask, model);
	const changes: SessionChange[] = [];
	model.on((c) => changes.push(c));
	const { sub, snap: open, rev: first } = caseSnap(name);
	let rev = first;
	/** The host's next patch on this subscription. */
	const patch = (body: SessionPatch3) => app.send({ v: 1, t: 'sub', m: { t: 'sub.patch', epoch: CASE_EPOCH, rev: ++rev, body } });
	bridge.ready();
	app.send({ v: 1, t: 'state', phase: 'opening' });
	app.send({ v: 1, t: 'term', attention, link: true });
	app.send({ v: 1, t: 'sub', m: sub });
	return { app, model, bridge, ask, senders, changes, open, patch };
}

/** The host's rows as a patch carries them. */
const rows = (list: Array<{ promptId: string; text: string; state: string; error?: string }>): SessionPatch3 =>
	({ rows: list.map((r) => ({ ...r, at: '2026-12-14T00:00:00Z' })) }) as SessionPatch3;
/** The protocol 3 request the page posted last. */
const lastReq = (app: FakeApp) => (app.posted.at(-1) as Extract<PageMessage, { t: 'req' }>).body;
const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('HostQueue: the host’s queue as the plugin’s view knows one', () => {
	function queued(attention: 'idle' | 'working' | 'blocked' = 'working') {
		const s = setup('claude-working', attention);
		const notices: string[] = [];
		const queue = new HostQueue(s.ask, s.model, s.senders, (m) => notices.push(m));
		let drawn = 0;
		queue.on(() => drawn++);
		return { ...s, queue, notices, drawn: () => drawn };
	}

	it('holds while the agent works, and behind rows already waiting', () => {
		const { queue, patch } = queued();
		expect(queue.holds('working')).toBe(true);
		expect(queue.holds('idle')).toBe(false);
		patch(rows([{ promptId: 'a', text: 'one', state: 'queued' }]));
		expect(queue.holds('idle')).toBe(true);
		expect(queue.holds('unknown')).toBe(false);
	});

	it('holds nothing from the box when the queue is off in settings, and still shows rows already waiting', () => {
		const s = setup('claude-working', 'working');
		let on = false;
		const queue = new HostQueue(s.ask, s.model, s.senders, () => {}, () => on);
		expect(queue.holds('working')).toBe(false);
		s.patch(rows([{ promptId: 'a', text: 'one', state: 'queued' }]));
		expect(queue.holds('idle')).toBe(false);
		expect(queue.rows.map((r) => r.text)).toEqual(['one']);
		on = true;
		expect(queue.holds('working')).toBe(true);
	});

	it('reads the setting as on unless it is off', () => {
		const store = (v: string | null) => ({ getItem: () => v });
		expect(nativeQueueOn(store(null))).toBe(true);
		expect(nativeQueueOn(store('on'))).toBe(true);
		expect(nativeQueueOn(store('off'))).toBe(false);
	});

	it('queues on the host and shows the row at once, then the host’s', async () => {
		const { queue, app, patch, drawn } = queued();
		const row = queue.add('after this turn');
		expect(lastReq(app)).toMatchObject({ t: 'session.prompt', promptId: row.id, text: 'after this turn', when: 'queue' });
		expect(queue.rows.map((r) => r.text)).toEqual(['after this turn']);
		await settle();
		const before = drawn();
		patch(rows([{ promptId: row.id, text: 'after this turn', state: 'queued' }]));
		expect(drawn()).toBeGreaterThan(before);
		expect(queue.rows).toEqual([{ id: row.id, text: 'after this turn', images: [], sending: false, error: null }]);
	});

	it('shows rows other devices queued, with the host’s word on each', () => {
		const { queue, patch } = queued();
		patch(rows([
			{ promptId: 'a', text: 'one', state: 'queued' },
			{ promptId: 'b', text: 'two', state: 'failed', error: 'the core is not connected' },
			{ promptId: 'c', text: 'three', state: 'unconfirmed', error: 'The agent has not confirmed it got this prompt.' },
			{ promptId: 'd', text: 'typed elsewhere', state: 'sent' },
			{ promptId: 'e', text: 'held by Claude', state: 'in-agent' },
		]));
		expect(queue.rows.map((r) => [r.id, r.error, r.unconfirmed])).toEqual([
			['a', null, undefined],
			['b', 'the core is not connected', undefined],
			['c', 'The agent has not confirmed it got this prompt.', 'c'],
		]);
	});

	it('edits, discards and sends now through the host', async () => {
		const { queue, app, patch } = queued();
		patch(rows([{ promptId: 'a', text: 'one', state: 'queued' }, { promptId: 'b', text: 'two', state: 'queued' }, { promptId: 'c', text: 'three', state: 'unconfirmed' }]));
		expect(queue.take('a')).toMatchObject({ id: 'a', text: 'one' });
		expect(lastReq(app)).toMatchObject({ t: 'session.queue', promptId: 'a', action: 'edit' });
		// Gone here at once, before the host's rows say so.
		expect(queue.rows.map((r) => r.id)).toEqual(['b', 'c']);
		expect(queue.discard('b')).toBe(true);
		expect(lastReq(app)).toMatchObject({ t: 'session.queue', promptId: 'b', action: 'discard' });
		await queue.sendNow('c');
		expect(lastReq(app)).toMatchObject({ t: 'session.queue', promptId: 'c', action: 'send-anyway' });
		patch(rows([{ promptId: 'z', text: 'last', state: 'queued' }]));
		await queue.sendNow('z');
		expect(lastReq(app)).toMatchObject({ t: 'session.queue', promptId: 'z', action: 'send-now' });
	});

	it('keeps a prompt the host could not take, says why, and queues it again on Send now', async () => {
		const { queue, app, notices } = queued();
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: false, code: 'unsupported', message: 'no queue' });
		const row = queue.add('keep me');
		await settle();
		expect(queue.rows).toMatchObject([{ id: row.id, text: 'keep me', sending: false, error: 'The host cannot do this from the phone yet.' }]);
		expect(notices).toHaveLength(1);
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true });
		await queue.sendNow(row.id);
		expect(lastReq(app)).toMatchObject({ t: 'session.prompt', promptId: row.id, when: 'queue' });
		expect(queue.rows).toMatchObject([{ id: row.id, error: null }]);
	});

	it('says when the host refuses Send now, and nothing when the row was already gone', async () => {
		const { queue, app, patch, notices } = queued('blocked');
		patch(rows([{ promptId: 'a', text: 'one', state: 'queued' }]));
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: false, code: 'blocked', message: 'x' });
		await queue.sendNow('a');
		expect(notices).toEqual(['Could not send the queued prompt (The agent is waiting for an answer first.)']);
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: false, code: 'stale', message: 'x' });
		await queue.sendNow('a');
		expect(notices).toHaveLength(1);
	});
});

describe('LiveSession', () => {
	it('holds the host’s session in the plugin’s terms and says what moved', () => {
		const { model, changes, open, patch, app } = setup('claude-working', 'working');
		expect(model.loaded).toBe(true);
		expect(model.state.turns.map((t) => t.id)).toEqual(open.turns.map((t) => t.id));
		expect(model.agentStatus).toBe('working');
		expect(model.format?.name).toBe('Claude');
		expect(changes.at(-1)).toMatchObject({ reset: true });
		patch({ turns: [{ id: 'u-c1-3', head: { live: false, outcome: 'completed' }, set: [{ key: 'x:m9', kind: 'text', messageId: 'm9', text: 'All tests pass.' }] }] });
		expect(changes.at(-1)).toMatchObject({ reset: false, changedTurnIds: ['u-c1-3'] });
		expect(model.state.turns.at(-1)).toMatchObject({ outcome: 'completed', entries: [{ kind: 'text', text: 'All tests pass.' }] });
		app.send({ v: 1, t: 'term', attention: 'done', link: true });
		expect(model.agentStatus).toBe('done');
		expect(changes.at(-1)).toEqual({ changedTurnIds: [], reset: false });
	});

	it('is a Codex session with its vocabulary, blocked on a request the card answers', () => {
		const { model } = setup('codex-approval', 'blocked');
		expect(model.format?.agent).toBe('codex');
		expect(model.agentStatus).toBe('blocked');
		expect(model.request?.managed?.answers).toEqual(['allow', 'deny']);
		expect(model.answeredByProtocol).toBe(true);
	});

	it('follows a managed Codex from its draft to its thread: the snapshot that replaces the draft re-keys the view, and the turn fills in', () => {
		const { app, model, changes, open } = setup('codex-first-message', 'idle');
		expect(model.state.turns).toEqual([]);
		const turn: Turn3 = { id: 't-1', n: 1, live: true, prompt: 'build it', headings: [], entries: [] };
		app.send({ v: 1, t: 'sub', m: { t: 'sub.snap', epoch: 'e-thread', rev: 1, body: { ...open, sessionKey: 'thread-1', replaces: open.sessionKey, turns: [turn] } } });
		expect(changes.at(-1)).toMatchObject({ reset: true });
		expect(model.state.turns.map((t) => [t.prompt, t.entries.length])).toEqual([['build it', 0]]);
		expect(model.agentStatus).toBe('working');
		// The patch after it is on the thread's subscription: applied, not a resync.
		app.send({ v: 1, t: 'sub', m: { t: 'sub.patch', epoch: 'e-thread', rev: 2, body: { turns: [{ id: 't-1', head: { live: false }, set: [{ key: 'x:a1', kind: 'text', messageId: 'a1', text: 'Done.' }] }] } } });
		expect(app.posted.some((m) => m.t === 'resync')).toBe(false);
		expect(model.state.turns.map((t) => [t.prompt, t.entries.map((e) => e.kind)])).toEqual([['build it', ['text']]]);
		expect(model.agentStatus).toBe('idle');
	});

	it('asks the app again on a rev hole', () => {
		const { app } = setup('claude-working');
		app.send({ v: 1, t: 'sub', m: { t: 'sub.patch', epoch: CASE_EPOCH, rev: caseSnap('claude-working').rev + 5, body: {} } });
		expect(app.posted.at(-1)).toEqual({ v: 1, t: 'resync' });
	});

	it('says why there is nothing to show, and nothing while the link is down', () => {
		const { app, model } = setup('claude-working');
		app.send({ v: 1, t: 'term', attention: 'idle', link: false });
		expect(model.agentStatus).toBe('unknown');
		expect(model.connected).toBe(false);
		app.send({ v: 1, t: 'state', phase: 'closed', message: 'exited' });
		expect(model.readProblem).toBe('The session ended (exited). Open the terminal to see the agent.');
	});

	// The page reads a session's end itself (ADR-0005): every shell passes the subscription on unopened.
	it('says how a session ended from the subscription, in the host’s words when it gave some, and is live again on the next snapshot', () => {
		const { app, model } = setup('claude-working');
		expect(model.readProblem).toBeNull();
		app.send({ v: 1, t: 'sub', m: { t: 'sub.end', code: 'exited', body: {} } });
		expect(model.readProblem).toBe('The session ended (the agent exited). Open the terminal to see the agent.');
		app.send({ v: 1, t: 'sub', m: { t: 'sub.end', code: 'no-session', body: { message: 'The session view needs the session hook. Install it from Settings.' } } });
		expect(model.readProblem).toBe('The session view needs the session hook. Install it from Settings. Open the terminal to see the agent.');
		app.send({ v: 1, t: 'sub', m: { t: 'sub.end', code: 'too-many', body: { message: 'At most 6 open sessions per link.' } } });
		expect(model.readProblem).toBe('This session cannot be shown here. At most 6 open sessions per link.');
		app.send({ v: 1, t: 'sub', m: { t: 'sub.end', code: 'too-many', body: null } });
		expect(model.readProblem).toBe('This session cannot be shown here: too many sessions are open on this device');
		app.send({ v: 1, t: 'state', phase: 'opening' });
		app.send({ v: 1, t: 'sub', m: caseSnap('claude-working').sub });
		expect(model.readProblem).toBeNull();
	});

	it('names earlier turns it does not hold', () => {
		const { model } = setup('long-500');
		expect(model.state.window?.earlier).toHaveLength(480);
	});

	it('shows the prompts Claude holds in its own queue', () => {
		const { model, patch } = setup('claude-working');
		patch(rows([{ promptId: 'in-agent:0:x', text: 'next', state: 'in-agent' }]));
		expect(model.state.pendingQueue).toEqual(['next']);
	});
});

describe('LiveSenders', () => {
	it('sends now while the agent rests, and into the turn while it works', async () => {
		const idle = setup('claude-working', 'idle');
		idle.patch({ turns: [{ id: idle.open.turns.at(-1)!.id, head: { live: false } }] });
		await idle.senders.send('t6', 'hello');
		expect(lastReq(idle.app)).toMatchObject({ t: 'session.prompt', sessionKey: idle.open.sessionKey, text: 'hello', when: 'now' });
		const busy = setup('claude-working', 'working');
		await busy.senders.send('t6', 'and this');
		expect(lastReq(busy.app)).toMatchObject({ t: 'session.prompt', when: 'steer' });
	});

	it('refuses a prompt in the host’s words when the agent is busy', async () => {
		const { app, senders } = setup('claude-working', 'idle');
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: false, code: 'busy', message: 'Agenten jobber' });
		await expect(senders.send('t6', 'typed')).rejects.toThrow('The agent is busy.');
	});

	it('sends the other way once when the turn ended or began under it', async () => {
		const { app, senders } = setup('claude-working', 'working');
		app.answer = (m) => {
			const body = (m as Extract<PageMessage, { t: 'req' }>).body as { when?: string };
			return body.when === 'steer' ? { v: 1, t: 'reply', id: m.id, ok: false, code: 'not-working', message: 'The agent is not working.' } : { v: 1, t: 'reply', id: m.id, ok: true };
		};
		await senders.send('t6', 'late');
		expect(lastReq(app)).toMatchObject({ t: 'session.prompt', text: 'late', when: 'now' });
	});

	it('answers the waiting card in the host’s terms', async () => {
		const { app, senders, model } = setup('codex-approval', 'blocked');
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: true, sent: 'accept', outcome: 'sent' } });
		await senders.respond('t2', model.request!.id, { type: 'allow' });
		expect(lastReq(app)).toMatchObject({ t: 'session.answer', requestId: model.request!.id, answer: { t: 'codex', decision: 'accept' } });
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: false, outcome: 'refused' } });
		await expect(senders.respond('t2', model.request!.id, { type: 'deny' })).rejects.toThrow('The agent refused the answer.');
		await expect(senders.respond('t2', 'another', { type: 'deny' })).rejects.toThrow('Already answered.');
	});

	it('interrupts, and offers Try again for its own unconfirmed prompt only', async () => {
		const { app, senders, patch } = setup('codex-unconfirmed', 'idle');
		await senders.interrupt();
		expect(lastReq(app)).toMatchObject({ t: 'session.interrupt' });
		expect(senders.unconfirmed()).toBeNull();
		await senders.send('t9', 'mine');
		const mine = lastReq(app).promptId as string;
		patch(rows([{ promptId: mine, text: 'mine', state: 'unconfirmed' }]));
		expect(senders.unconfirmed()).toEqual({ message: 'The agent has not confirmed it got this prompt.', intentId: mine });
		await senders.send('t9', 'mine', undefined, { sendAnyway: mine });
		expect(lastReq(app)).toMatchObject({ t: 'session.queue', promptId: mine, action: 'send-anyway' });
	});

	it('offers the pickers the host enables, with the host’s choices', async () => {
		const { senders, app } = setup('codex-approval');
		const settings = senders.settings();
		expect(settings?.settings.length).toBeGreaterThan(0);
		const setting = settings!.settings[0]!;
		const choice = settings!.choices!('t2', setting)![0]!;
		if (setting === 'model') await settings!.setModel('t2', choice.value, 'session');
		else if (setting === 'effort') await settings!.setEffort('t2', choice.value, 'session');
		else await settings!.setMode('t2', choice.value);
		expect(lastReq(app)).toMatchObject({ t: 'session.setting', setting, value: choice.value, scope: 'session' });
		expect(setup('claude-question').senders.settings()).toBeNull();
	});

	it('changes Codex’s settings during a turn, and Claude’s only at rest', () => {
		for (const [name, midTurn] of [['codex-approval', true], ['claude-working', false]] as const) {
			const { model, senders } = setup(name);
			const pick = { current: null, options: [{ id: 'a', label: 'A' }], scopes: ['session'], enabled: true };
			model.view!.info = { ...model.view!.info, model: pick } as never;
			expect(senders.settings()?.midTurn).toBe(midTurn);
		}
	});

	it('offers this session and the default where the host does, and sends the one picked', async () => {
		const { app, model, senders } = setup('claude-working');
		const pick = (scopes: string[]) => ({ current: null, options: [{ id: 'opus', label: 'Opus' }], scopes, enabled: true });
		const info = (scopes: string[]) => (model.view!.info = { ...model.view!.info, model: pick(scopes), effort: pick(scopes) } as never);
		info(['session', 'default']);
		expect(senders.settings()!.scopes).toEqual(['session', 'default']);
		await senders.settings()!.setModel('t2', 'opus', 'default');
		expect(lastReq(app)).toMatchObject({ t: 'session.setting', setting: 'model', value: 'opus', scope: 'default' });
		info(['session']);
		expect(senders.settings()!.scopes).toEqual(['session']);
	});

	it('times out a request the app never answers', async () => {
		const { app, senders } = setup('claude-working');
		app.answer = () => null;
		await expect(senders.interrupt()).rejects.toThrow('The phone did not hear back from the host.');
	});
});

describe('What the page asks of its session, as the app gets it', () => {
	/** The posted requests' texts, without the ids made up on the way. */
	const texts = (app: FakeApp) => app.posted.filter((m) => 'id' in m).map((m) => JSON.stringify(m).replace(/,"id":"[^"]*"\}$/, '}').replace(/"promptId":"[pq][a-z0-9]{10,}"/, '"promptId":"made"'));
	const req = (body: string) => `{"v":1,"t":"req","body":${body}}`;

	it('is protocol 3’s request with the session’s key, to the byte', async () => {
		const claude = setup('claude-working', 'idle');
		const key = `"sessionKey":${JSON.stringify(claude.open.sessionKey)}`;
		const queue = new HostQueue(claude.ask, claude.model, claude.senders);
		claude.patch({ ...rows([{ promptId: 'a', text: 'one', state: 'queued' }]), turns: [{ id: claude.open.turns.at(-1)!.id, head: { live: false } }] });
		await claude.senders.send('t6', 'hello');
		queue.add('later');
		queue.discard('a');
		await claude.senders.recheck('t6', 'b');
		await claude.senders.interrupt();
		claude.app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { sessionKey: claude.open.sessionKey, turns: [], earlier: 0 } });
		await loadEarlier(claude.ask, claude.model);
		expect(texts(claude.app)).toEqual([
			req(`{"t":"session.prompt",${key},"promptId":"made","text":"hello","when":"now"}`),
			req(`{"t":"session.prompt",${key},"promptId":"made","text":"later","when":"queue"}`),
			req(`{"t":"session.queue",${key},"promptId":"a","action":"discard"}`),
			req(`{"t":"session.queue",${key},"promptId":"b","action":"retry"}`),
			req(`{"t":"session.interrupt",${key}}`),
			req(`{"t":"session.earlier",${key},"before":${JSON.stringify(claude.open.turns[0]!.id)},"turns":20}`),
		]);

		const codex = setup('codex-approval', 'blocked');
		const thread = `"sessionKey":${JSON.stringify(codex.open.sessionKey)}`;
		codex.app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: true } });
		await codex.senders.respond('t2', codex.model.request!.id, { type: 'allow' });
		await codex.senders.settings()!.setModel('t2', 'gpt-5.4', 'session');
		await codex.senders.settings()!.setEffort('t2', 'high', 'session');
		await codex.senders.settings()!.setMode('t2', 'read-only');
		expect(texts(codex.app)).toEqual([
			req(`{"t":"session.answer",${thread},"requestId":${JSON.stringify(codex.open.pending!.id)},"answer":{"t":"codex","decision":"accept"}}`),
			req(`{"t":"session.setting",${thread},"setting":"model","value":"gpt-5.4","scope":"session"}`),
			req(`{"t":"session.setting",${thread},"setting":"effort","value":"high","scope":"session"}`),
			req(`{"t":"session.setting",${thread},"setting":"mode","value":"read-only","scope":"session"}`),
		]);
	});

	it('is refused here while the session is not open, every kind of it, and nothing is posted', async () => {
		const app = new FakeApp();
		const model = new LiveSession({ claude: CLAUDE_FORMAT, codex: CODEX_VOCABULARY }, atOnce);
		const ask = askSession(new BridgeClient(app, (m) => model.receive(m), 200), model);
		const senders = new LiveSenders(ask, model);
		const all: SessionRequest[] = [
			{ t: 'session.prompt', promptId: 'p', text: 'x', when: 'now' },
			{ t: 'session.answer', requestId: 'r', answer: { t: 'trust' } },
			{ t: 'session.interrupt' },
			{ t: 'session.queue', promptId: 'p', action: 'retry' },
			{ t: 'session.setting', setting: 'model', value: 'm', scope: 'session' },
		];
		const refused = { code: 'not-open', message: 'The session is not open yet.' };
		for (const request of all) await expect(ask(request), request.t).rejects.toMatchObject(refused);
		await expect(loadEarlier(ask, model)).rejects.toMatchObject(refused);
		await expect(senders.send('t6', 'x')).rejects.toThrow('The session is not open yet.');
		await expect(senders.interrupt()).rejects.toThrow('The session is not open yet.');
		await expect(senders.recheck('t6', 'p')).rejects.toThrow('The session is not open yet.');
		const queue = new HostQueue(ask, model, senders);
		queue.add('x');
		await settle();
		expect(queue.rows).toMatchObject([{ text: 'x', sending: false, error: 'The session is not open yet.' }]);
		expect(app.posted).toEqual([]);
	});

	it('is refused for older turns when the session has none', async () => {
		const { app, ask, model, patch, open } = setup('claude-working');
		patch({ removed: open.turns.map((t) => t.id) });
		const posted = app.posted.length;
		await expect(loadEarlier(ask, model)).rejects.toMatchObject({ code: 'not-open', message: 'There are no turns to load before.' });
		expect(app.posted).toHaveLength(posted);
	});

	it('takes an answer the host said nothing about as one that may not have arrived, and one gone as done', async () => {
		const { app, senders, model } = setup('codex-approval', 'blocked');
		const id = model.request!.id;
		await expect(senders.respond('t2', id, { type: 'allow' })).rejects.toThrow('The answer may not have arrived.');
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: false, outcome: 'gone' } });
		await senders.respond('t2', id, { type: 'allow' });
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: false, outcome: 'uncertain', error: 'the link fell' } });
		await expect(senders.respond('t2', id, { type: 'allow' })).rejects.toThrow('the link fell');
	});
});

describe('fixtures/bridge (shared with SessionPageBridgeTest.kt and BridgeTests.swift)', () => {
	const files = readdirSync(BRIDGE).filter((f) => f.endsWith('.json'));
	it('has both directions', () => {
		expect(files.some((f) => f.startsWith('app.'))).toBe(true);
		expect(files.some((f) => f.startsWith('page.'))).toBe(true);
	});
	for (const f of files) {
		const json = JSON.parse(readFileSync(join(BRIDGE, f), 'utf8')) as { v: number; t: string };
		it(f, () => {
			expect(json.v).toBe(1);
			if (f.startsWith('app.')) expect(parseAppMessage(JSON.stringify(json))).toEqual(json);
			else expect(['ready', 'resync', 'terminal', 'req']).toContain(json.t);
		});
	}
	it('is what the page sends', () => {
		const page = (name: string) => JSON.parse(readFileSync(join(BRIDGE, `page.${name}.json`), 'utf8')) as PageMessage;
		const { app } = setup('codex-approval', 'blocked');
		expect(app.posted[0]).toEqual(page('ready'));
	});
});

describe('LiveSession: its views draw at most once per frame', () => {
	const reply = (n: number): SessionPatch3 => ({ turns: [{ id: 'grown', full: turn('grown', 90, `line ${n}`) }] });
	const turn = (id: string, n: number, text: string): Turn3 => ({ id, n, live: true, entries: [{ key: 'a', kind: 'text', messageId: 'a', text }] }) as unknown as Turn3;

	it('tells them once of 200 waiting patches, of a state that is what one draw each ends on', () => {
		const frames = handFrames();
		const waited = setup('claude-working', 'working', frames.clock);
		const each = setup('claude-working', 'working');
		frames.run();
		waited.changes.length = 0;
		each.changes.length = 0;
		for (let i = 0; i < 200; i++) for (const s of [waited, each]) s.patch(reply(i));
		expect(waited.changes).toEqual([]);
		// What acts on the session (a prompt's sender, an answer) reads it as it is, drawn or not.
		expect(waited.model.state).toEqual(each.model.state);
		frames.run();
		expect(waited.changes).toEqual([{ changedTurnIds: ['grown'], reset: false }]);
		expect(each.changes).toHaveLength(200);
		frames.run();
		expect(waited.changes).toHaveLength(1);
	});

	it('names the turns in the session’s order, and none that came and went before the frame', () => {
		const frames = handFrames();
		const s = setup('claude-working', 'working', frames.clock);
		frames.run();
		s.changes.length = 0;
		s.patch({ turns: [{ id: 'b', full: turn('b', 92, 'b') }] });
		s.patch({ turns: [{ id: 'gone', full: turn('gone', 93, 'gone') }] });
		s.patch({ turns: [{ id: 'a', full: turn('a', 91, 'a') }], removed: ['gone'] });
		frames.run();
		expect(s.changes).toEqual([{ changedTurnIds: ['a', 'b'], removedTurnIds: ['gone'], reset: false }]);
	});

	it('draws what waited before older turns come in front, and those by themselves', () => {
		const frames = handFrames();
		const s = setup('claude-working', 'working', frames.clock);
		frames.run();
		s.changes.length = 0;
		s.patch(reply(1));
		s.model.earlierPage({ sessionKey: s.open.sessionKey, turns: [turn('older', -1, 'older')], earlier: 0 });
		expect(s.changes.map((c) => [c.changedTurnIds, c.reset, c.earlier])).toEqual([[['grown'], false, undefined], [[], true, true]]);
	});

	it('tells what follows the steps at every message: a turn that ended unseen is still an ended turn', () => {
		const frames = handFrames();
		const s = setup('claude-working', 'working', frames.clock);
		const steps: Array<string | null> = [];
		frames.run();
		s.changes.length = 0;
		s.model.onEach(() => steps.push(s.model.attention));
		s.app.send({ v: 1, t: 'term', attention: 'done', link: true });
		s.app.send({ v: 1, t: 'term', attention: 'working', link: true });
		expect(steps).toEqual(['done', 'working']);
		expect(s.changes).toEqual([]);
	});

	it('asks for the whole in order when turns come in front of those drawn', () => {
		const s = setup('claude-working', 'working');
		s.changes.length = 0;
		s.patch({ turns: [{ id: 'front', full: turn('front', -1, 'front') }] });
		s.patch({ turns: [{ id: 'end', full: turn('end', 99, 'end') }] });
		expect(s.changes).toEqual([{ changedTurnIds: [], reset: true, earlier: true }, { changedTurnIds: ['end'], removedTurnIds: [], reset: false }]);
	});

	it('knows a change that only appends', () => {
		expect(onlyAppends([], [], ['a', 'b'])).toBe(true);
		expect(onlyAppends(['a', 'b'], [], ['a', 'b', 'c'])).toBe(true);
		expect(onlyAppends(['a', 'b', 'c'], ['b'], ['a', 'c'])).toBe(true);
		// The tail's cut turn goes, and the turns before the newest come.
		expect(onlyAppends(['cut', 'd'], ['cut'], ['a', 'b', 'd'])).toBe(false);
		expect(onlyAppends(['a', 'b'], [], ['b', 'a'])).toBe(false);
		// Gone and back within a frame: taken out first, then drawn at the end.
		expect(onlyAppends(['a', 'b'], ['a'], ['a', 'b'])).toBe(false);
		expect(onlyAppends(['a', 'b'], ['b'], ['a', 'b'])).toBe(true);
	});

	it('merges a reset over everything that came with it', () => {
		const some = { changedTurnIds: ['a'], removedTurnIds: ['x'], reset: false };
		expect(mergeChanges(some, { changedTurnIds: [], reset: true })).toEqual({ changedTurnIds: [], reset: true });
		expect(mergeChanges({ changedTurnIds: [], reset: true }, some)).toEqual({ changedTurnIds: [], reset: true });
	});
});
