// The fake host's session replay (design 05, 8): what the Android track codes against.
import { describe, expect, it } from 'vitest';
import { applyTurnPatch, type Turn } from '@gjetr-live/conversation';
import { fakeClock, hostMessage, parseHostMessage, type HostBody, type HostMessage } from '@gjetr-live/protocol';
import type { FeatureMessage } from '@gjetr-live/engine';
import { lineIdOf } from '@gjetr-live/targets-hc';
import { fakeWorkspaceCore } from '../src/fake.ts';
import { fakeSessions } from '../src/fakeSessions.ts';
import { herdrFeatures } from '../src/herdr/front.ts';
import { startHerdr } from '../src/herdr/hub.ts';

type FeatureBody = FeatureMessage extends infer M ? (M extends unknown ? Omit<M, 'v'> : never) : never;
const flush = async (n = 40) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

async function setup(kind: 'phone' | 'cli' = 'phone') {
	const clock = fakeClock(Date.parse('2026-12-12T12:00:00Z'));
	const core = fakeWorkspaceCore().core;
	const hub = startHerdr({ spawn: core.spawn, clock });
	const front = herdrFeatures({ hub, clock, hostName: 'box', lineIdOf, session: fakeSessions({ clock }) });
	await flush();
	const inbox: HostMessage[] = [];
	const link = front.open({
		device: { id: 'd1', kind, name: 'p' },
		features: new Set(['workspace', 'session', 'ui']),
		send: (b: HostBody) => inbox.push(parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!),
		sendBinary: () => {},
	});
	const send = async (m: FeatureBody) => {
		link.message({ v: 1, ...m } as FeatureMessage);
		await flush();
	};
	const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
	return { clock, inbox, send, of };
}

describe('fake host sessions', () => {
	it('says host.settings first and marks the session terminals in the workspace', async () => {
		const t = await setup();
		expect(t.of('host.settings')[0]).toMatchObject({ requireTap: false });
		const terms = t.of('workspace')[0]!.terms;
		expect(terms.find((x) => x.addr === 't6')?.session).toBe('claude-code');
		expect(terms.find((x) => x.addr === 't2')).toMatchObject({ session: 'codex', request: { kind: 'codex-command', decidable: true } });
		expect(terms.find((x) => x.addr === 'mac/t3')?.sessionWhy).toMatch(/managed/);
	});

	it('replays claude-working: snapshot, then patches that chain and apply', async () => {
		const t = await setup();
		await t.send({ t: 'session.open', reqId: 'o1', addr: 't6' });
		const snap = t.of('session.snapshot')[0]!;
		expect(snap).toMatchObject({ reqId: 'o1', agent: 'claude-code', addr: 't6' });
		const turns = new Map<string, Turn>(snap.turns.map((x) => [x.id, x]));
		t.clock.advance(10_000);
		await flush();
		let rev = snap.rev;
		for (const p of t.of('session.patch')) {
			expect(p.rev).toBe(++rev);
			for (const tp of p.turns ?? []) {
				const id = 'full' in tp ? tp.full.id : tp.id;
				turns.set(id, applyTurnPatch(turns.get(id), tp)!);
			}
		}
		expect(turns.get('u-c1-3')).toMatchObject({ live: false, outcome: 'completed' });
		// A prompt: the row, then the turn with its words.
		await t.send({ t: 'session.prompt', reqId: 'p1', sessionKey: snap.sessionKey, promptId: 'pr-1', text: 'Ship it', when: 'now' });
		t.clock.advance(5000);
		await flush();
		const rows = t.of('session.patch').flatMap((p) => p.rows ?? []);
		expect(rows[0]).toMatchObject({ promptId: 'pr-1', text: 'Ship it', state: 'sending' });
		const last = t.of('session.patch').at(-1)!;
		expect(last.rev).toBe(t.of('session.patch').length + snap.rev);
		expect(JSON.stringify(t.of('session.patch'))).toContain('"text":"Ship it"');
	});

	it('answers a Codex approval and a notification decision; earlier pages for long-500', async () => {
		const t = await setup();
		await t.send({ t: 'session.open', reqId: 'o1', addr: 't2' });
		const snap = t.of('session.snapshot')[0]!;
		expect(snap.pending).toMatchObject({ kind: 'codex-command', state: 'open', answerable: { now: 'yes' } });
		await t.send({ t: 'session.answer', reqId: 'a1', sessionKey: snap.sessionKey, requestId: snap.pending!.id, answer: { t: 'codex', decision: 'accept' } });
		t.clock.advance(5000);
		await flush();
		expect(t.of('session.answered')[0]).toMatchObject({ reqId: 'a1', ok: true, outcome: 'sent' });
		expect(t.of('session.patch').some((p) => p.pending === null)).toBe(true);
		await t.send({ t: 'term.decide', reqId: 'd1', addr: 't2', requestId: 'nope', decision: 'approve' });
		expect(t.of('error').at(-1)).toMatchObject({ reqId: 'd1', code: 'request-gone' });

		await t.send({ t: 'session.open', reqId: 'o2', addr: 't4' });
		const long = t.of('session.snapshot').at(-1)!;
		expect(long.turns).toHaveLength(20);
		expect(long.earlier).toBe(480);
		await t.send({ t: 'session.earlier', reqId: 'e1', sessionKey: long.sessionKey, before: long.turns[0]!.id, turns: 20 });
		const page = t.of('session.page')[0]!;
		expect(page.turns.map((x) => x.n)).toEqual(Array.from({ length: 20 }, (_, i) => 461 + i));
		expect(page.earlier).toBe(460);
	});

	it('rotates codex-first-message to its thread, and broadcasts the approval setting', async () => {
		const t = await setup();
		await t.send({ t: 'session.open', reqId: 'o1', addr: 't8' });
		const draft = t.of('session.snapshot')[0]!;
		expect(draft.turns).toEqual([]);
		await t.send({ t: 'session.prompt', reqId: 'p1', sessionKey: draft.sessionKey, promptId: 'pr-1', text: 'hello b10', when: 'now' });
		t.clock.advance(5000);
		await flush();
		const rotated = t.of('session.snapshot')[1]!;
		expect(rotated).toMatchObject({ replaces: draft.sessionKey, addr: 't11' });
		expect(t.of('session.patch').at(-1)).toMatchObject({ sessionKey: rotated.sessionKey, rev: 1 });
		await t.send({ t: 'host.setting', reqId: 's1', requireTap: true });
		expect(t.of('host.settings').at(-1)).toMatchObject({ requireTap: true });
		expect(t.of('ack').at(-1)).toMatchObject({ reqId: 's1' });
		// Design 06: "Park the call after" on its own keeps "Require a tap"; neither is refused.
		await t.send({ t: 'host.setting', reqId: 's2', parkAfterSec: 30 });
		expect(t.of('host.settings').at(-1)).toEqual({ v: 1, t: 'host.settings', requireTap: true, parkAfterSec: 30 });
		await t.send({ t: 'host.setting', reqId: 's3' });
		expect(t.of('error').at(-1)).toMatchObject({ reqId: 's3', code: 'bad-setting' });
	});

	it('says no-session for a terminal without one', async () => {
		const t = await setup();
		await t.send({ t: 'session.open', reqId: 'o1', addr: 't3' });
		expect(t.of('error')[0]).toMatchObject({ reqId: 'o1', code: 'no-session' });
	});

	it('acks every session.prompt once, as the real host does, before the case plays its rows', async () => {
		for (const addr of ['t6', 't9']) {
			const t = await setup();
			await t.send({ t: 'session.open', reqId: 'o1', addr });
			const key = t.of('session.snapshot')[0]!.sessionKey;
			await t.send({ t: 'session.prompt', reqId: 'p1', sessionKey: key, promptId: 'pr1', text: 'hello', when: addr === 't6' ? 'steer' : 'now' });
			t.clock.advance(5000);
			await flush();
			expect(t.of('ack').filter((a) => a.reqId === 'p1')).toHaveLength(1);
		}
	});

	it('starts plain Codex as a terminal without a session view, managed Codex on its server', async () => {
		const t = await setup();
		await t.send({ t: 'term.start', reqId: 's1', cwd: '/home/user/code/demo', agent: 'codex-plain' });
		await t.send({ t: 'term.start', reqId: 's2', cwd: '/home/user/code/demo', agent: 'codex' });
		const [plain, managed] = t.of('term.started');
		const terms = t.of('workspace')[0]!.terms;
		const p = terms.find((x) => x.addr === plain!.addr)!;
		expect(p.session).toBeUndefined();
		expect(p.sessionWhy).toMatch(/managed/);
		expect(terms.find((x) => x.addr === managed!.addr)?.session).toBe('codex');
	});
});
