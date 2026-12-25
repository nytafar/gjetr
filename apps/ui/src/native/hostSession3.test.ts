import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import type { Turn3 } from '@gjetr/protocol/v3';
import { BridgeClient, type AppMessage, type BridgePort, type PageMessage } from './bridge';
import { HostSession3, pluginInfo, pluginTurn3, type SubMessage } from './hostSession3';
import { LiveSenders, LiveSession, SessionRequests } from './live';
import { atOnce } from '../testing/frames';
import { p3sub as sub } from './testing/fixtures';

const BRIDGE = join(import.meta.dirname, '../../../../fixtures/bridge');

describe('HostSession3 over fixtures/protocol3', () => {
	it('takes the snapshot, then a patch and a whole new turn that follow it', () => {
		const s = new HostSession3();
		expect(s.apply(sub('host.sub.snap.session'))).toEqual({ reset: true, changed: [], removed: [] });
		const held = s.view!.turns.length;
		expect(s.apply(sub('host.sub.patch.session'))).toMatchObject({ reset: false, changed: ['u-2'] });
		const u2 = s.view!.turns.find((t) => t.id === 'u-2')!;
		expect(u2.live).toBe(false);
		expect(u2.entries.map((e) => e.key)).toEqual(['call-4', 'tx-3']);
		expect(s.apply(sub('host.sub.patch.session.full'))).toMatchObject({ changed: ['u-3'] });
		expect(s.view!.turns.length).toBe(held + 1);
		expect(s.view!.earlier).toBe('unknown');
		expect(s.view!.rev).toBe(43);
	});

	it('keeps the turns a patch did not touch, and draws only what differs when the same session comes again', () => {
		const s = new HostSession3();
		s.apply(sub('host.sub.snap.session'));
		const [u1, u2] = s.view!.turns;
		s.apply(sub('host.sub.patch.session'));
		expect(s.view!.turns[0]).toBe(u1);
		expect(s.view!.turns[1]).not.toBe(u2);
		// A resubscribe: the same session whole, one turn changed. No reset, and the rest keep their objects.
		const again = structuredClone(sub('host.sub.snap.session', { rev: 50 }));
		const body = again.body as { turns: Turn3[] };
		body.turns[1] = { ...body.turns[1]!, live: false };
		expect(s.apply(again)).toEqual({ reset: false, changed: ['u-2'], removed: [] });
		expect(s.view!.turns[0]).toBe(u1);
	});

	it('resets on a rotation (another session key)', () => {
		const s = new HostSession3();
		s.apply(sub('host.sub.snap.session'));
		expect(s.apply(sub('host.sub.snap.session.rotated'))).toEqual({ reset: true, changed: [], removed: [] });
		expect(s.view!.turns).toEqual([]);
	});

	it('asks again on a hole or another epoch, and drops patches until a snapshot', () => {
		const s = new HostSession3();
		s.apply(sub('host.sub.snap.session'));
		expect(s.apply(sub('host.sub.patch.session.full'))).toBe('resync');
		expect(s.apply(sub('host.sub.patch.session'))).toBeNull();
		s.apply(sub('host.sub.snap.session'));
		expect(s.apply(sub('host.sub.patch.session', { epoch: 'other' }))).toBe('resync');
	});

	it('ignores a patch it already holds', () => {
		const s = new HostSession3();
		s.apply(sub('host.sub.snap.session', { rev: 42 }));
		expect(s.apply(sub('host.sub.patch.session'))).toBeNull();
	});

	it('a transcript read whole after its tail: the second snapshot replaces the tail, cut turn and all', () => {
		// As the real host did on a cold open (17.12): the tail numbered from 1, then the whole read renumbered.
		const t = (id: string, n: number): Turn3 => ({ id, n, live: false, prompt: id, headings: [], entries: [] });
		const snap = (rev: number, turns: Turn3[], earlier: number | 'unknown'): SubMessage => ({
			t: 'sub.snap', epoch: 'e1', rev, body: { sessionKey: 'k', addr: 't1', agent: 'claude-code', info: { agent: 'claude-code', cwd: '/', model: { asOf: 'live', options: [], scopes: [], enabled: false }, mode: { asOf: 'live', options: [], scopes: [], enabled: false } }, turns, earlier, pending: null, rows: [] },
		});
		const s = new HostSession3();
		s.apply(snap(2, [t('msg_cut', 1), t('a', 2), t('b', 3)], 'unknown'));
		const change = s.apply(snap(3, [t('a', 21), t('b', 22)], 20));
		expect(s.view!.turns.map((x) => x.id)).toEqual(['a', 'b']);
		expect(change).toMatchObject({ removed: ['msg_cut'] });
		// Turns "Load earlier" brought stay through the next snapshot of the same epoch, and only those.
		s.page({ sessionKey: 'k', turns: [t('y', 19), t('z', 20)], earlier: 18 });
		s.apply(snap(4, [t('a', 21), t('b', 22)], 20));
		expect(s.view!.turns.map((x) => x.id)).toEqual(['y', 'z', 'a', 'b']);
		s.apply({ ...snap(1, [t('a', 3), t('b', 4)], 2), epoch: 'e2' });
		expect(s.view!.turns.map((x) => x.id)).toEqual(['a', 'b']);
	});

	it('reads the plugin’s session info out of the host’s', () => {
		const s = new HostSession3();
		s.apply(sub('host.sub.snap.session'));
		const info = s.view!.info;
		const p = pluginInfo(info);
		expect(p.cwd).toBe(info.cwd);
		expect(p.model).toEqual(info.model.current ? { id: info.model.current.id, label: info.model.current.label } : undefined);
		expect(pluginInfo({ ...info, branch: 'main', agentVersion: '2.1', context: { used: 1000, window: 200_000 } } as typeof info)).toMatchObject({
			gitBranch: 'main',
			agentVersion: '2.1',
			contextUsed: 1000,
			contextWindow: { tokens: 200_000, source: 'agent' },
		});
	});

	it('says when the subscription ended', () => {
		expect(new HostSession3().apply({ t: 'sub.end', code: 'exited', body: {} })).toEqual({ ended: 'exited' });
	});

	it('every fixture turn is a plugin turn: no keys, numbers or cuts left, cuts said in words', () => {
		const long = sub('host.sub.snap.session.long').body as { turns: Turn3[] };
		for (const t of [...(sub('host.sub.snap.session').body as { turns: Turn3[] }).turns, ...long.turns]) {
			const p = pluginTurn3(t) as unknown as Record<string, unknown>;
			expect(p).not.toHaveProperty('n');
			expect(p).not.toHaveProperty('live');
			expect(p).not.toHaveProperty('cuts');
			for (const e of p.entries as Array<Record<string, unknown>>) {
				expect(e).not.toHaveProperty('key');
				expect(e).not.toHaveProperty('cuts');
			}
		}
		const cut: Turn3 = {
			id: 'u-9', n: 9, live: false, prompt: 'long', headings: [], promptImages: 2,
			cuts: [{ path: ['prompt'], omitted: 1200 }, { path: ['entries'], omitted: 3 }],
			entries: [{ key: 'c:1', kind: 'tool', id: 'c1', name: 'Bash', input: { command: 'x' }, result: 'out', status: 'done', notification: null, report: null, cuts: [{ path: ['result'], omitted: 50 }] }],
		};
		const p = pluginTurn3(cut);
		expect(p.prompt).toContain('1,200 more characters');
		expect(p.entries.map((e) => e.kind)).toEqual(['notice', 'notice', 'tool']);
		expect((p.entries[2] as { result: string }).result).toContain('50 more characters');
	});

	it('says at a turn’s end how many of its tool calls failed, as the host counted them', () => {
		const t = (sub('host.sub.snap.session').body as { turns: Turn3[] }).turns.find((x) => x.failedCalls)!;
		const p = pluginTurn3(t);
		expect(p).not.toHaveProperty('failedCalls');
		expect(p.entries.at(-1)).toEqual({ kind: 'notice', text: '1 tool call in this turn failed.', at: t.endTs ?? t.ts, tone: 'warn' });
		expect(pluginTurn3({ ...t, failedCalls: 3 }).entries.at(-1)).toMatchObject({ text: '3 tool calls in this turn failed.' });
		expect(pluginTurn3({ ...t, failedCalls: undefined }).entries.length).toBe(t.entries.length);
	});
});

/** The app's end in a test. */
class FakeApp implements BridgePort {
	onmessage: ((event: { data: unknown }) => void) | null = null;
	readonly posted: PageMessage[] = [];
	answer: (m: PageMessage & { id: string }) => AppMessage | null = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: {} });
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

describe('the page over protocol 3', () => {
	function setup() {
		const app = new FakeApp();
		const model = new LiveSession({ claude: CLAUDE_FORMAT, codex: CODEX_VOCABULARY }, atOnce);
		const bridge = new BridgeClient(app, (m) => model.receive(m), 200);
		const requests = new SessionRequests(bridge, model);
		const senders = new LiveSenders(requests, model);
		bridge.ready();
		app.send({ v: 1, t: 'state', phase: 'live' });
		app.send({ v: 1, t: 'term', attention: 'idle', link: true });
		app.send({ v: 1, t: 'sub', m: sub('host.sub.snap.session') });
		return { app, model, requests, senders };
	}

	it('shows the turns as the plugin’s, and follows patches', () => {
		const { app, model } = setup();
		expect(model.state.turns.length).toBeGreaterThan(0);
		expect(model.state.turns.every((t) => !('n' in t))).toBe(true);
		app.send({ v: 1, t: 'sub', m: sub('host.sub.patch.session') });
		expect(model.state.turns.find((t) => t.id === 'u-2')?.outcome).toBe('completed');
	});

	it('sends its requests as protocol 3’s, with the session’s key', async () => {
		const { app, model, senders } = setup();
		const key = model.view!.sessionKey;
		await senders.interrupt();
		expect(app.posted.at(-1)).toMatchObject({ t: 'req', body: { t: 'session.interrupt', sessionKey: key } });
		await senders.send('t7', 'Run the tests');
		expect(app.posted.at(-1)).toMatchObject({ t: 'req', body: { t: 'session.prompt', sessionKey: key, text: 'Run the tests', when: 'now' } });
	});

	it('loads earlier turns from the answer to session.earlier', async () => {
		const { app, model, requests } = setup();
		const first = model.host.view!.turns[0]!;
		const older: Turn3 = { id: 'u-0', n: first.n - 1, live: false, prompt: 'before', headings: [], entries: [] };
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { sessionKey: model.view!.sessionKey, turns: [older], earlier: 0 } });
		await requests.request({ t: 'earlier' });
		expect(app.posted.at(-1)).toMatchObject({ t: 'req', body: { t: 'session.earlier', before: first.id, turns: 20 } });
		expect(model.state.turns[0]?.id).toBe('u-0');
		expect(model.loadingEarlier).toBe(false);
	});

	it('reads the answer to session.answer from the reply’s body', async () => {
		const { app, requests } = setup();
		app.answer = (m) => ({ v: 1, t: 'reply', id: m.id, ok: true, body: { ok: true, outcome: 'sent' } });
		const r = await requests.request({ t: 'answer', requestId: 'tu-1', answer: { t: 'trust' } });
		expect(r.answered).toMatchObject({ ok: true, outcome: 'sent' });
	});
});

describe('fixtures/bridge for protocol 3', () => {
	// What goes each way, for the app's tests (SessionBridgeTest reads the same files).
	const files: Record<string, unknown> = {
		'app.sub.snap': { v: 1, t: 'sub', m: { t: 'sub.snap', epoch: 's-1c9e', rev: 41, body: { sessionKey: 'k', addr: 't7', agent: 'claude-code', info: {}, turns: [], earlier: 0, pending: null, rows: [] } } },
		'app.sub.end': { v: 1, t: 'sub', m: { t: 'sub.end', code: 'exited', body: {} } },
		'app.reply.body': { v: 1, t: 'reply', id: 'w9', ok: true, body: { ok: true, outcome: 'sent' } },
		'page.req': { v: 1, t: 'req', id: 'w9', body: { t: 'session.interrupt', sessionKey: 'k' } },
		'page.req.prompt': { v: 1, t: 'req', id: 'w10', body: { t: 'session.prompt', sessionKey: 'k', promptId: 'p1', text: 'Run the tests', when: 'now' } },
	};
	it('are as the page sends and reads them', () => {
		for (const [name, value] of Object.entries(files)) {
			const path = join(BRIDGE, `${name}.json`);
			if (!existsSync(path) && process.env.WRITE_FIXTURES) writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
			expect(JSON.parse(readFileSync(path, 'utf8')), name).toEqual(value);
		}
	});
});
