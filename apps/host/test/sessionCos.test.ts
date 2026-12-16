// The native view on the CoS line (05 §10, now in scope): CoS's own Codex thread, read on CoS's App Server with
// thread/read + thread/turns/list (never thread/resume, which would load it with our settings), its
// turns live while CoS works, read-only, and the server is CoS's: never closed by the native view.
import { describe, expect, it } from 'vitest';
import { connectAppServer, cosTargets, type AppServer, type CosThreadSource } from '@gjetr-live/codex';
import { fakeAppServer } from '@gjetr-live/codex/testing';
import type { DelegationEvent, FeatureMessage } from '@gjetr-live/engine';
import { HerdrState } from '@gjetr-live/herdr';
import { fakeClock, hostMessage, parseHostMessage, type HostBody, type HostMessage } from '@gjetr-live/protocol';
import { applyTurnPatch, type Turn } from '@gjetr-live/conversation';
import type { ManagedBinding, ManagedCodex } from '../src/session/managed.ts';
import { createSessionService, LINGER_MS, WHY } from '../src/session/service.ts';

type FeatureBody = FeatureMessage extends infer M ? (M extends unknown ? Omit<M, 'v'> : never) : never;
const micro = async (n = 40) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

async function setup(o: { saved?: string | null; source?: (cos: ReturnType<typeof cosTargets>, as: AppServer) => CosThreadSource; fused?: (as: AppServer) => Promise<ManagedBinding> } = {}) {
	const clock = fakeClock(Date.parse('2026-12-13T12:00:00Z'));
	const fake = fakeAppServer({ clock, turnDelayMs: 1000, turnReply: (s) => (s.includes('"ask me') ? '[waiting] Which session?' : '[done] t7 is running.') });
	const as = await connectAppServer(fake.open, { client: { name: 't', version: '0' }, clock });
	let stored = o.saved ?? null;
	const cos = cosTargets({
		appServer: () => as, instructions: 'COS', cwd: '/tmp/cos', approvalPolicy: 'never', sandbox: 'danger-full-access',
		threadStore: { load: () => stored, save: (id) => (stored = id) },
	});
	const herdr = new HerdrState();
	herdr.apply({ kind: 'snapshot', seq: 1, terminals: [] });
	const fused = o.fused ? await o.fused(as) : null;
	const svc = createSessionService({
		herdr, request: (async () => ({})) as never, clock, hostId: 'h',
		connectCodex: fused ? async () => as : () => Promise.reject(new Error('no managed codex here')),
		...(fused ? { cosSession: () => fused } : {}),
		managed: {} as ManagedCodex,
		settings: { get: () => ({ requireTap: false, parkAfterSec: 15 }), set: () => {} },
		cos: o.source ? o.source(cos, as) : cos,
	});
	const step = async (ms = 200) => {
		await micro();
		clock.advance(ms);
		await micro();
	};
	const inbox: HostMessage[] = [];
	const fs = svc.join({ device: { id: 'p', kind: 'phone', name: 'Pixel' }, features: new Set(['workspace', 'term', 'session', 'ui']), send: (b: HostBody) => inbox.push(parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!), sendBinary: () => {} });
	const send = async (m: FeatureBody) => {
		fs.message({ v: 1, ...m } as FeatureMessage);
		await step();
	};
	const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
	/** The session as the phone holds it after every snapshot and patch; throws on a rev gap. */
	const held = () => {
		let rev = -1;
		const turns = new Map<string, Turn>();
		for (const m of inbox) {
			if (m.t === 'session.snapshot') {
				rev = m.rev;
				turns.clear();
				for (const t of m.turns) turns.set(t.id, t);
			} else if (m.t === 'session.patch') {
				if (m.rev !== rev + 1) throw new Error(`rev gap ${rev} -> ${m.rev}`);
				rev = m.rev;
				for (const p of m.turns ?? []) {
					const id = 'full' in p ? p.full.id : p.id;
					turns.set(id, applyTurnPatch(turns.get(id), p)!);
				}
			}
		}
		return [...turns.values()];
	};
	/** Runs one CoS request to its end (the fake answers after 1 s). */
	const ask = async (id: string, text: string) => {
		const out: DelegationEvent[] = [];
		const run = (async () => {
			for await (const e of cos.delegate('cos', { id, text, via: 'text' })) out.push(e);
		})();
		for (let i = 0; i < 8; i++) await step(250);
		await run;
		return out;
	};
	return { clock, fake, as, cos, svc, send, of, held, step, ask, inbox };
}

const textOf = (t: Turn) => JSON.stringify(t);

describe('the session view on the CoS line', () => {
	it('says there is no session view before CoS has a thread', async () => {
		const t = await setup();
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		expect(t.of('error')).toEqual([expect.objectContaining({ reqId: 'r1', code: 'no-session', message: WHY.cosNoThread })]);
	});

	it("shows CoS's thread: its requests and answers, read without loading the thread, settings shown but fixed", async () => {
		const t = await setup();
		await t.ask('d1', 'check t7');
		const threadId = t.cos.threadId()!;
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		// The answer to the open comes at once; the whole thread follows once it is read (as for any Codex the native view).
		expect(t.of('session.snapshot')[0]).toMatchObject({ reqId: 'r1', sessionKey: `cos:${threadId}`, addr: 'cos' });
		const snap = t.of('session.snapshot').at(-1);
		expect(snap).toMatchObject({ sessionKey: `cos:${threadId}`, addr: 'cos', agent: 'codex', pending: null, rows: [] });
		expect(snap!.turns).toHaveLength(1);
		expect(textOf(snap!.turns[0]!)).toContain('check t7');
		expect(textOf(snap!.turns[0]!)).toContain('[done] t7 is running.');
		expect(snap!.info).toMatchObject({ cwd: '/tmp/cos', model: { enabled: false, current: { id: 'gpt-fake' } } });
		// Read with thread/read + thread/turns/list; CoS's own thread/start was the only load.
		expect(t.fake.core.calls('thread/read')).toHaveLength(1);
		expect(t.fake.core.calls('thread/turns/list')).toHaveLength(1);
		expect(t.fake.core.calls('thread/resume')).toHaveLength(0);
	});

	it('follows CoS live: a running turn, then its answer', async () => {
		const t = await setup();
		await t.ask('d1', 'check t7');
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		const run = (async () => {
			for await (const _ of t.cos.delegate('cos', { id: 'd2', text: 'ask me something', via: 'call' }));
		})();
		await t.step(300);
		const during = t.held();
		expect(during).toHaveLength(2);
		expect(during.at(-1)!.live).toBe(true);
		expect(textOf(during.at(-1)!)).toContain('ask me something');
		for (let i = 0; i < 6; i++) await t.step(250);
		await run;
		const after = t.held();
		expect(after.at(-1)!.live).toBe(false);
		expect(textOf(after.at(-1)!)).toContain('[waiting] Which session?');
		expect((await t.cos.list())[0]).toMatchObject({ activity: 'waiting' });
	});

	it('is read-only: prompts, settings, answers and interrupts are refused', async () => {
		const t = await setup();
		await t.ask('d1', 'check t7');
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		const key = t.of('session.snapshot')[0]!.sessionKey;
		await t.send({ t: 'session.prompt', reqId: 'p1', sessionKey: key, promptId: 'x', text: 'hei', when: 'now' });
		await t.send({ t: 'session.setting', reqId: 'p2', sessionKey: key, setting: 'effort', value: 'high', scope: 'session' });
		await t.send({ t: 'session.interrupt', reqId: 'p3', sessionKey: key });
		await t.send({ t: 'session.answer', reqId: 'p4', sessionKey: key, requestId: 'q', answer: { t: 'codex', decision: 'accept' } });
		expect(t.of('error').map((e) => [e.reqId, e.code, e.message])).toEqual([
			['p1', 'unsupported', WHY.cosReadOnly], ['p2', 'unsupported', WHY.cosReadOnly], ['p3', 'unsupported', WHY.cosReadOnly], ['p4', 'unsupported', WHY.cosReadOnly],
		]);
		expect(t.fake.core.calls('turn/start')).toHaveLength(1);
		expect(t.fake.core.calls('turn/interrupt')).toHaveLength(0);
	});

	it("never closes CoS's App Server: CoS keeps working after the view is closed and dropped", async () => {
		const t = await setup();
		await t.ask('d1', 'check t7');
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		await t.send({ t: 'session.close', sessionKey: t.of('session.snapshot')[0]!.sessionKey });
		await t.step(LINGER_MS + 1000);
		t.svc.close();
		expect(t.as.ended).toBe(false);
		expect((await t.ask('d2', 'check t8')).at(-1)).toMatchObject({ type: 'result', final: true });
	});

	it('moves an open session view to a new CoS thread, as a rotation', async () => {
		let id = 'thread-old';
		const listeners = new Set<(id: string) => void>();
		const t = await setup({
			saved: 'thread-old',
			source: (_cos, as) => ({ lineId: 'cos', threadId: () => id, appServer: () => as, onThread: (h) => (listeners.add(h), () => listeners.delete(h)) }),
		});
		await t.ask('d1', 'check t7'); // CoS resumes thread-old on the fake
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		expect(t.of('session.snapshot')[0]!.sessionKey).toBe('cos:thread-old');
		// CoS moved to a fresh thread (the fake knows it once it is resumed).
		t.fake.core.receive({ id: 900, method: 'thread/resume', params: { threadId: 'thread-new' } });
		id = 'thread-new';
		for (const h of listeners) h(id);
		await t.step(300);
		const snaps = t.of('session.snapshot');
		expect(snaps.find((m) => m.replaces)).toMatchObject({ sessionKey: 'cos:thread-new', replaces: 'cos:thread-old', addr: 'cos' });
		expect(snaps.at(-1)).toMatchObject({ sessionKey: 'cos:thread-new' });
		expect(snaps.at(-1)!.turns).toEqual([]);
	});
});

describe('the fused CoS (design 09)', () => {
	it('shows the CoS session itself on the CoS line, writable: a prompt is a turn on its thread', async () => {
		const t = await setup({
			fused: async (as) => {
				const thread = (await as.request<{ thread: { id: string } }>('thread/start', { cwd: '/tmp/harness' })).thread.id;
				return { bindingId: 'b1', gen: 1, sock: '/tmp/b1.sock', bin: '/usr/bin/codex', version: '0.178.0', scope: 'cwd:/tmp/harness', thread, server: 'srv', tui: 'tui', name: 'cos', cwd: '/tmp/harness', local: true, cos: '/tmp/harness' };
			},
		});
		await t.send({ t: 'session.open', reqId: 'r1', addr: 'cos' });
		const snap = t.of('session.snapshot')[0]!;
		const thread = t.fake.core.calls('thread/start')[0] && snap.sessionKey.split(':')[2];
		expect(snap.sessionKey).toBe(`codex:b1:${thread}`);
		await t.send({ t: 'session.prompt', reqId: 'p1', sessionKey: snap.sessionKey, promptId: 'x', text: 'What is on my plate', when: 'now' });
		expect(t.of('error')).toEqual([]);
		expect(t.fake.core.calls('turn/start').at(-1)!.params).toMatchObject({ threadId: thread });
	});
});
