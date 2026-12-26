import { describe, expect, it } from 'vitest';
import {
	creditPayload,
	decodeTermFrame,
	encodeTermFrame,
	fakeClock,
	hostMessage,
	parseHostMessage,
	resizePayload,
	TermFrameKind,
	type HostBody,
	type HostMessage,
} from '@gjetr/protocol';
import { FEATURE_MESSAGE_TYPES, type FeatureMessage } from '@gjetr/engine';
import { fakeCore } from '@gjetr/hc/testing';
import { lineIdOf } from '@gjetr/targets-hc';
import { fakeWorkspaceCore } from '../src/fake.ts';
import { herdrFeatures, type SessionFeature } from '../src/herdr/front.ts';
import { startHerdr } from '../src/herdr/hub.ts';
import { workspaceFeed } from '../src/herdr/workspaceFeed.ts';

type FeatureBody = FeatureMessage extends infer M ? (M extends unknown ? Omit<M, 'v'> : never) : never;
const flush = async (n = 40) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};
const bytes = (s: string) => new TextEncoder().encode(s);
const str = (b: Uint8Array) => new TextDecoder().decode(b);

async function setup(core = fakeWorkspaceCore().core, features = ['workspace', 'term'], sessionPart?: SessionFeature) {
	const clock = fakeClock(Date.parse('2026-12-12T12:00:00Z'));
	const hub = startHerdr({ spawn: core.spawn, clock });
	const front = herdrFeatures({ hub, clock, hostName: 'box', lineIdOf, ...(sessionPart ? { session: sessionPart } : {}) });
	await flush();
	const inbox: HostMessage[] = [];
	const frames: Array<{ streamId: number; kind: number; payload: Uint8Array }> = [];
	const session = front.open({
		device: { id: 'd1', kind: 'phone', name: 'p' },
		features: new Set(features),
		// Every message must pass the wire schema.
		send: (b: HostBody) => inbox.push(parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!),
		sendBinary: (d) => {
			const f = decodeTermFrame(d)!;
			frames.push({ ...f, payload: f.payload.slice() });
		},
	});
	const send = async (m: FeatureBody) => {
		session.message({ v: 1, ...m } as FeatureMessage);
		await flush();
	};
	const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
	return { clock, hub, front, core, session, inbox, frames, send, of };
}

describe('workspace', () => {
	it('joins with the whole workspace: machines, spaces from herdr-app, terms with attention', async () => {
		const t = await setup();
		const w = t.of('workspace')[0]!;
		expect(w.machines).toEqual([
			{ name: 'box', state: 'local' },
			{ name: 'mac', state: 'connected' },
			{ name: 'studio', state: 'unreachable', why: 'cannot reach studio: ssh: connect to host studio port 22: Connection timed out' },
		]);
		expect(w.spaces.map((s) => [s.id, s.tabs.map((x) => [x.id, x.name, x.terminals])])).toEqual([
			['sp-vault', [['tb-h1', '', ['t1', 't3']], ['tb-h2', 'review', ['t2']]]],
			['sp-gjetr', [['tb-g1', '', ['t4']], ['tb-g2', 'mac', ['mac/t3']]]],
		]);
		const byAddr = Object.fromEntries(w.terms.map((x) => [x.addr, x]));
		expect(byAddr.t1).toMatchObject({
			machine: 'box', name: 'vault-2', agent: 'claude-code', isAgent: true, spaceId: 'sp-vault', tabId: 'tb-h1', attention: 'blocked',
			status: { state: 'blocked', kind: 'permission', msg: 'approve Bash: npm test' }, turn: 4, seenTurn: 3, pinned: false,
			lineId: 'hc:t1', session: 'claude-code', size: { cols: 52, rows: 30 }, where: 'vault / 1',
		});
		expect(byAddr.t3).toMatchObject({ agent: 'bash', isAgent: false, attention: 'idle', spaceId: 'sp-vault' });
		expect(byAddr.t3!.lineId).toBeUndefined();
		expect(byAddr.t4).toMatchObject({ attention: 'done', pinned: true, lineId: 'hc:t4' });
		expect(byAddr.t5).toMatchObject({ attention: 'idle' });
		expect(byAddr.t5!.spaceId).toBeUndefined();
		expect(byAddr['mac/t3']).toMatchObject({ machine: 'mac', agent: 'codex', spaceId: 'sp-gjetr', tabId: 'tb-g2', lineId: 'hc:mac/t3' });
	});

	it('patches at most every 250 ms, rev by one, whole Term per changed terminal; missed sends it all again', async () => {
		const t = await setup();
		const rev = t.of('workspace')[0]!.rev;
		t.core.emit('status', 't2', { status: { state: 'done', app: 'codex' }, reported: true, status_ms: 1 });
		t.core.emit('turn', 't2', { turn: 8, state: 'done' });
		await flush();
		expect(t.of('workspace.patch')).toHaveLength(0);
		t.clock.advance(250);
		const p = t.of('workspace.patch');
		expect(p).toHaveLength(1);
		expect(p[0]).toMatchObject({ rev: rev + 1, terms: [{ addr: 't2', attention: 'done', turn: 8, seenTurn: 7 }] });
		t.core.emit('removed', 't3', {});
		await flush();
		t.clock.advance(250);
		expect(t.of('workspace.patch')[1]).toMatchObject({ rev: rev + 2, removed: ['t3'] });
		t.core.missed();
		await flush();
		expect(t.of('workspace').at(-1)!.rev).toBe(rev + 3);
	});

	it('workspace.sync answers with the whole workspace', async () => {
		const t = await setup();
		await t.send({ t: 'workspace.sync' });
		expect(t.of('workspace')).toHaveLength(2);
	});

	it('leaves out title and where when the workspace would pass the limit', async () => {
		const terminals = Array.from({ length: 50 }, (_, i) => ({ address: `t${i}`, state: 'live', argv: ['claude'], cwd: '/w', title: 'x'.repeat(100), labels: { where: 'y'.repeat(100) }, turn: 0 }));
		const core = fakeCore({ terminals });
		const clock = fakeClock();
		const hub = startHerdr({ spawn: core.spawn, clock });
		await flush();
		const feed = workspaceFeed({ state: hub.state, clock, hostName: 'box', lineIdOf, trimBytes: 10_000 });
		const got: HostBody[] = [];
		feed.join((b) => got.push(b));
		const w = got[0] as Extract<HostBody, { t: 'workspace' }>;
		expect(w.terms).toHaveLength(50);
		expect(w.terms.some((x) => x.title || x.where)).toBe(false);
	});
});

describe('seen and pinned', () => {
	it('term.looking writes herdr.seen once per turn; mark unread and pin are acked', async () => {
		const t = await setup();
		await t.send({ t: 'term.looking', addr: 't4', looking: true });
		expect(t.core.labelWrites).toEqual([{ terminal: 't4', labels: { 'herdr.seen': '12' } }]);
		await t.send({ t: 'term.looking', addr: 't4', looking: true });
		await t.send({ t: 'term.mark', reqId: 'r1', addr: 't4', unread: true });
		expect(t.core.labelWrites.at(-1)).toEqual({ terminal: 't4', labels: { 'herdr.seen': '11' } });
		expect(t.core.labelWrites).toHaveLength(2); // the screen on t4 does not overrule the unread
		await t.send({ t: 'term.mark', reqId: 'r2', addr: 't4', pinned: false });
		expect(t.core.labelWrites.at(-1)).toEqual({ terminal: 't4', labels: { 'herdr.pinned': '' } });
		expect(t.of('ack').map((a) => a.reqId)).toEqual(['r1', 'r2']);
		await t.send({ t: 'term.mark', reqId: 'r3', addr: 't99', pinned: true });
		expect(t.of('error').at(-1)).toMatchObject({ reqId: 'r3', code: 'unknown-terminal' });
		// The workspace shows the labels' effect.
		t.clock.advance(250);
		expect(t.of('workspace.patch').at(-1)!.terms?.find((x) => x.addr === 't4')).toMatchObject({ attention: 'done', seenTurn: 11, pinned: false });
	});

	it('stops looking when the link goes', async () => {
		const t = await setup();
		await t.send({ t: 'term.looking', addr: 't2', looking: true });
		t.session.close();
		t.core.emit('status', 't2', { status: { state: 'done', app: 'codex' }, reported: true });
		t.core.emit('turn', 't2', { turn: 8, state: 'done' });
		await flush();
		expect(t.core.labelWrites).toEqual([]); // t2 was at seen = turn: nothing to write, and nothing after
	});
});

describe('terminal streams', () => {
	it('attach: term.attached, then the first paint as binary frames; keys, credit and resize go to hc', async () => {
		const core = fakeCore({
			terminals: [{ address: 't1', state: 'live', argv: ['claude'], cwd: '/w', labels: {}, turn: 0 }],
			recordings: { t1: [{ kind: 0, payload: bytes('\x1b[2Jpaint') }, { kind: 0, payload: new Uint8Array(150 * 1024).fill(66) }] },
		});
		const t = await setup(core);
		await t.send({ t: 'term.attach', reqId: 'a1', addr: 't1', cols: 52, rows: 30, observe: false });
		const att = t.of('term.attached')[0]!;
		expect(att).toMatchObject({ reqId: 'a1', streamId: 1, addr: 't1', observe: false, automaticInput: true, resizeNotifications: false });
		expect(t.inbox.findIndex((m) => m.t === 'term.attached')).toBeLessThan(t.inbox.length);
		expect(str(t.frames[0]!.payload)).toBe('\x1b[2Jpaint');
		// 150 KiB of DATA in pieces of at most 64 KiB.
		expect(t.frames.slice(1).map((f) => f.payload.length)).toEqual([65536, 65536, 22528]);
		expect(t.frames.every((f) => f.streamId === 1 && f.kind === TermFrameKind.Data)).toBe(true);
		t.session.binary(encodeTermFrame(1, TermFrameKind.Data, bytes('ls\r')));
		t.session.binary(encodeTermFrame(1, TermFrameKind.Credit, creditPayload(4096)));
		t.session.binary(encodeTermFrame(1, TermFrameKind.Resize, resizePayload(60, 20)));
		t.session.binary(encodeTermFrame(1, TermFrameKind.AutomaticInput, bytes('\x1b[?62c')));
		t.session.binary(encodeTermFrame(9, TermFrameKind.Data, bytes('nobody')));
		await flush();
		expect(core.input.map((i) => [i.kind, i.kind === 3 ? [...i.payload] : str(i.payload)])).toEqual([[0, 'ls\r'], [3, [60, 0, 20, 0]], [6, '\x1b[?62c']]);
		expect(core.credited.get('t1')).toBe(4096);
		core.closeStreams('t1', { reason: 'exited', exit_code: 0, signal: null });
		await flush();
		expect(t.of('term.closed')).toEqual([{ v: 1, t: 'term.closed', streamId: 1, reason: 'exited', exitCode: 0, signal: null }]);
	});

	it('detach, unknown terminals, at most four streams, and streams end with the hc connection', async () => {
		const t = await setup();
		await t.send({ t: 'term.attach', reqId: 'x', addr: 't404', cols: 50, rows: 20, observe: false });
		expect(t.of('error')[0]).toMatchObject({ reqId: 'x', code: 'unknown-terminal' });
		for (const id of ['a', 'b', 'c', 'd', 'e']) await t.send({ t: 'term.attach', reqId: id, addr: 't3', cols: 50, rows: 20, observe: true });
		// Ids are unique per link; the refused attach used 1.
		expect(t.of('term.attached').map((a) => a.streamId)).toEqual([2, 3, 4, 5]);
		expect(t.of('error')[1]).toMatchObject({ reqId: 'e', code: 'too-many-streams' });
		expect(t.of('term.attached')[0]).toMatchObject({ observe: true, resizeNotifications: true });
		await t.send({ t: 'term.detach', streamId: 3 });
		expect(t.of('term.closed')).toEqual([{ v: 1, t: 'term.closed', streamId: 3, reason: 'detached' }]);
		t.core.kill();
		await flush();
		expect(t.of('term.closed').map((c) => [c.streamId, c.reason])).toEqual([[3, 'detached'], [2, 'connection-lost'], [4, 'connection-lost'], [5, 'connection-lost']]);
	});

	it('refuses term messages on a link that asked only for the workspace', async () => {
		const t = await setup(undefined, ['workspace']);
		await t.send({ t: 'term.attach', reqId: 'z', addr: 't1', cols: 50, rows: 20, observe: false });
		expect(t.of('error')[0]).toMatchObject({ reqId: 'z', code: 'feature-off' });
	});
});

describe('the session part', () => {
	it('gets every feature message but the terminals\' own', async () => {
		const got: string[] = [];
		const part: SessionFeature = { extras: () => ({}), hidden: () => false, bind() {}, join: () => ({ message: (m) => void got.push(m.t), close() {} }), close() {} };
		const t = await setup(undefined, ['workspace', 'term', 'session', 'ui', 'session-markdown'], part);
		for (const type of FEATURE_MESSAGE_TYPES) await t.send({ t: type } as FeatureBody);
		const own = ['workspace.sync', 'term.looking', 'term.mark', 'term.attach', 'term.detach'];
		expect(got).toEqual(FEATURE_MESSAGE_TYPES.filter((x) => !own.includes(x)));
	});
});
