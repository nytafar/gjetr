import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import { PromptHeldBack } from '@plugin/native/promptSender';
import type { SessionChange } from '@plugin/native/sessionModel';
import { BridgeClient, parseAppMessage, type AppMessage, type BridgePort, type PageMessage } from './bridge';
import { LiveSenders, LiveSession } from './live';
import { frames, sessionCase } from './testing/fixtures';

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

function setup(name: string, attention: 'idle' | 'working' | 'blocked' | 'done' = 'idle') {
	const app = new FakeApp();
	const model = new LiveSession({ claude: CLAUDE_FORMAT, codex: CODEX_VOCABULARY });
	const bridge = new BridgeClient(app, (m) => model.receive(m), 200);
	model.onResync = () => bridge.post({ v: 1, t: 'resync' });
	const senders = new LiveSenders(bridge, model);
	const changes: SessionChange[] = [];
	model.on((c) => changes.push(c));
	const { open, script } = sessionCase(name);
	bridge.ready();
	app.send({ v: 1, t: 'state', phase: 'live' });
	app.send({ v: 1, t: 'term', attention, link: true });
	app.send({ v: 1, t: 'frame', msg: open });
	return { app, model, bridge, senders, changes, open, script };
}

describe('LiveSession', () => {
	it('holds the host’s session in the plugin’s terms and says what moved', () => {
		const { model, changes, open, script, app } = setup('claude-working', 'working');
		expect(model.loaded).toBe(true);
		expect(model.state.turns.map((t) => t.id)).toEqual(open.turns.map((t) => t.id));
		expect(model.agentStatus).toBe('working');
		expect(model.format?.name).toBe('Claude');
		expect(changes.at(-1)).toMatchObject({ reset: true });
		for (const f of frames(script, undefined, { rev: open.rev, key: open.sessionKey })) app.send({ v: 1, t: 'frame', msg: f });
		expect(changes.at(-1)).toMatchObject({ reset: false, changedTurnIds: ['u-c1-3'] });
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

	it('asks the app again on a rev hole', () => {
		const { app, open } = setup('claude-working');
		app.send({ v: 1, t: 'frame', msg: { v: 1, t: 'session.patch', sessionKey: open.sessionKey, rev: open.rev + 5 } });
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

	it('names earlier turns it does not hold', () => {
		const { model } = setup('long-500');
		expect(model.state.window?.earlier).toHaveLength(480);
	});

	it('shows the prompts Claude holds in its own queue', () => {
		const { app, model, open } = setup('claude-working');
		app.send({ v: 1, t: 'frame', msg: { v: 1, t: 'session.patch', sessionKey: open.sessionKey, rev: open.rev + 1, rows: [{ promptId: 'in-agent:0:x', text: 'next', state: 'in-agent', at: '2026-12-14T00:00:00Z' }] } });
		expect(model.state.pendingQueue).toEqual(['next']);
	});
});

describe('LiveSenders', () => {
	it('sends now while the agent rests, and into the turn while it works', async () => {
		const idle = setup('claude-working', 'idle');
		idle.app.send({ v: 1, t: 'frame', msg: { ...idle.open, turns: idle.open.turns.map((t) => ({ ...t, live: false })) } });
		await idle.senders.send('t6', 'hello');
		expect(idle.app.posted.at(-1)).toMatchObject({ t: 'prompt', text: 'hello', when: 'now' });
		const busy = setup('claude-working', 'working');
		await busy.senders.send('t6', 'and this');
		expect(busy.app.posted.at(-1)).toMatchObject({ t: 'prompt', when: 'steer' });
	});

	it('holds a queued row back when the host says the agent is busy', async () => {
		const { app, senders } = setup('claude-working', 'idle');
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: false, code: 'busy', message: 'Agenten jobber' });
		await expect(senders.send('t6', 'queued', undefined, { held: true })).rejects.toBeInstanceOf(PromptHeldBack);
		await expect(senders.send('t6', 'typed')).rejects.toThrow('The agent is busy.');
	});

	it('answers the waiting card in the host’s terms', async () => {
		const { app, senders, model } = setup('codex-approval', 'blocked');
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, answered: { v: 1, t: 'session.answered', reqId: 'r', ok: true, sent: 'accept', outcome: 'sent' } });
		await senders.respond('t2', model.request!.id, { type: 'allow' });
		expect(app.posted.at(-1)).toMatchObject({ t: 'answer', requestId: model.request!.id, answer: { t: 'codex', decision: 'accept' } });
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, answered: { v: 1, t: 'session.answered', reqId: 'r', ok: false, outcome: 'refused' } });
		await expect(senders.respond('t2', model.request!.id, { type: 'deny' })).rejects.toThrow('The agent refused the answer.');
		await expect(senders.respond('t2', 'another', { type: 'deny' })).rejects.toThrow('Already answered.');
	});

	it('interrupts, and offers Try again for its own unconfirmed prompt only', async () => {
		const { app, senders, open } = setup('codex-unconfirmed', 'idle');
		await senders.interrupt();
		expect(app.posted.at(-1)).toMatchObject({ t: 'interrupt' });
		expect(senders.unconfirmed()).toBeNull();
		await senders.send('t9', 'mine');
		const mine = (app.posted.at(-1) as Extract<PageMessage, { t: 'prompt' }>).promptId;
		app.send({ v: 1, t: 'frame', msg: { v: 1, t: 'session.patch', sessionKey: open.sessionKey, rev: open.rev + 1, rows: [{ promptId: mine, text: 'mine', state: 'unconfirmed', at: '2026-12-14T00:00:00Z' }] } });
		expect(senders.unconfirmed()).toEqual({ message: 'The agent has not confirmed it got this prompt.', intentId: mine });
		await senders.send('t9', 'mine', undefined, { sendAnyway: mine });
		expect(app.posted.at(-1)).toMatchObject({ t: 'queue', promptId: mine, action: 'send-anyway' });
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
		expect(app.posted.at(-1)).toMatchObject({ t: 'setting', setting, value: choice.value });
		expect(setup('claude-question').senders.settings()).toBeNull();
	});

	it('times out a request the app never answers', async () => {
		const { app, senders } = setup('claude-working');
		app.answer = () => null;
		await expect(senders.interrupt()).rejects.toThrow('The phone did not hear back from the host.');
	});
});

describe('fixtures/bridge (shared with SessionBridgeTest.kt)', () => {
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
			else expect(['ready', 'resync', 'prompt', 'answer', 'interrupt', 'queue', 'setting', 'earlier', 'terminal']).toContain(json.t);
		});
	}
	it('is what the page sends', async () => {
		const page = (name: string) => JSON.parse(readFileSync(join(BRIDGE, `page.${name}.json`), 'utf8')) as PageMessage;
		const { app, senders, model } = setup('codex-approval', 'blocked');
		await senders.respond('t2', model.request!.id, { type: 'allow' });
		const sent = app.posted.at(-1) as Extract<PageMessage, { t: 'answer' }>;
		expect({ ...sent, id: 'w1', requestId: 'r' }).toEqual({ ...page('answer.codex'), requestId: 'r' });
		expect(app.posted[0]).toEqual(page('ready'));
	});
});
