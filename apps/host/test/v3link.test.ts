// Protocol 3 on the fake host (design 11): the hello with the token, the welcome with caps,
// subscriptions to the workspace and the alert set (and a resume that holds them getting nothing), a page's
// request answered as `rep`, terminal frames behind type 0x01, and what ends a link. Over a real socket.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
	AgentPage,
	AgentReceipt,
	AlertsBody,
	bodyJson,
	decodeTransport,
	encodeControl,
	encodeJson,
	encodeTerm,
	Parts,
	RepError,
	SUBPROTOCOL_3,
	TermInfo,
	WelcomeBody,
	WorkspacePatchBody,
	WorkspaceSnap,
	type Header,
	type Transport,
} from '@gjetr/protocol/v3';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { DeviceRegistry } from '../src/devices.ts';
import { serve, type RunningHost } from '../src/serve.ts';

let host: RunningHost | null = null;
let state: string;
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), 'gjetr-v3-'));
	process.env.GJETR_STATE_DIR = state;
	process.env.GJETR_RUNTIME_DIR = join(state, 'run');
	process.env.GJETR_CONFIG_DIR = join(state, 'config');
});
afterEach(async () => {
	await host?.stop();
	host = null;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null | false, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error('timeout');
		await wait(20);
	}
}

interface Got {
	header: Header;
	body: unknown;
}

/** A protocol 3 client: control messages joined and parsed, terminal frames kept. */
async function client(url: string, protocols = [SUBPROTOCOL_3]) {
	const ws = new WebSocket(url, protocols);
	const got: Got[] = [];
	const frames: Array<Extract<Transport, { kind: 'term' }>> = [];
	const parts = new Parts();
	let closed: { code: number; reason: string } | null = null;
	ws.on('message', (data, isBinary) => {
		if (!isBinary) return void got.push({ header: { t: 'TEXT' }, body: data.toString() });
		const m = decodeTransport(new Uint8Array(data as Buffer));
		if (m.kind === 'term') return void frames.push(m);
		if (m.kind !== 'control') return;
		const whole = parts.add(m);
		if (whole) got.push({ header: whole.header, body: bodyJson(whole.body) });
	});
	ws.on('close', (code, reason) => (closed = { code, reason: reason.toString() }));
	await new Promise<void>((res, rej) => {
		ws.once('open', () => res());
		ws.once('error', rej);
	});
	const sendAll = (msgs: Uint8Array[]) => {
		for (const b of msgs) ws.send(b);
	};
	return {
		ws,
		got,
		frames,
		closed: () => closed,
		send: (header: Header, body?: unknown) => sendAll(encodeJson(header, body)),
		raw: (b: Uint8Array | string) => ws.send(b),
		find: (pred: (g: Got) => boolean) => until(() => got.find(pred)),
		since(n: number) {
			return got.slice(n);
		},
	};
}

const hello = (token: string, extra: Record<string, unknown> = {}) => ({
	token,
	device: { kind: 'phone', name: 'p3' },
	app: { name: 'test', version: '0' },
	caps: ['calls', 'alerts', 'subs', 'term', 'usage', 'park'],
	...extra,
});

async function start() {
	const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
	host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
	return { token, url: host.endpoints[0]! };
}

describe('protocol 3 on the host', () => {
	it('welcomes a paired device, serves the workspace and the alert set, and resumes what a client holds', async () => {
		const { token, url } = await start();
		const c = await client(url);
		c.send({ t: 'hello' }, hello(token));
		const w = await c.find((g) => g.header.t === 'welcome');
		const welcome = WelcomeBody.parse(w.body);
		expect(welcome.caps).toEqual(['calls', 'alerts', 'subs', 'term', 'usage', 'park']);
		expect(welcome.snapshot.lines.map((l) => l.id)).toContain('hc:t1');
		// The shell opens these as v1's bodies.
		expect(c.got.some((g) => g.header.t === 'host.settings')).toBe(true);

		c.send({ t: 'sub', sub: 1 }, { kind: 'alerts' });
		c.send({ t: 'sub', sub: 2 }, { kind: 'workspace' });
		const a = await c.find((g) => g.header.t === 'sub.snap' && g.header.sub === 1);
		const set = AlertsBody.parse(a.body);
		expect(set.alerts.some((x) => x.kind === 'permission' || x.kind === 'question')).toBe(true);
		expect(set.summary.needs).toBeGreaterThan(0);
		for (const x of set.alerts) if (x.kind === 'permission' && x.request) expect(x.id).toBe(`p:${x.addr}:${x.request.id}`);
		const snap = await c.find((g) => g.header.t === 'sub.snap' && g.header.sub === 2);
		expect(WorkspaceSnap.parse(snap.body).spaces.map((s) => s.name)).toEqual(['vault', 'gjetr']);

		// A second link that holds the same epoch and rev gets nothing for either.
		const c2 = await client(url);
		const held = [
			{ sub: 1, what: { kind: 'workspace' }, epoch: snap.header.epoch, rev: snap.header.rev },
			{ sub: 2, what: { kind: 'alerts' }, epoch: a.header.epoch, rev: a.header.rev },
		];
		c2.send({ t: 'hello' }, hello(token, { subs: held }));
		await c2.find((g) => g.header.t === 'welcome');
		await wait(300);
		const ws2 = c2.got.filter((g) => g.header.t === 'sub.snap' && g.header.sub === 1);
		expect(ws2).toEqual([]);
		// The alert set's epoch is the link's: another link gets it again.
		expect(c2.got.some((g) => g.header.t === 'sub.snap' && g.header.sub === 2)).toBe(true);
		c.ws.close();
		c2.ws.close();
	});

	it('patches the workspace while subscribed, and answers a page request as rep', async () => {
		const { token, url } = await start();
		const c = await client(url);
		c.send({ t: 'hello' }, hello(token));
		await c.find((g) => g.header.t === 'welcome');
		c.send({ t: 'sub', sub: 3 }, { kind: 'workspace' });
		const snap = await c.find((g) => g.header.t === 'sub.snap' && g.header.sub === 3);
		c.send({ t: 'sub', sub: 4 }, { kind: 'alerts' });
		const a = await c.find((g) => g.header.t === 'sub.snap' && g.header.sub === 4);
		const before = c.got.length;
		// term.mark is a page's request: answered by rid, and the workspace changes (t5, idle, turns done).
		c.send({ t: 'req', rid: 'r1' }, { t: 'term.mark', addr: 't5', unread: true });
		const rep = await c.find((g) => g.header.t === 'rep' && g.header.rid === 'r1');
		expect(rep.header.code).toBeUndefined();
		const p = await until(() => c.since(before).find((g) => g.header.t === 'sub.patch' && g.header.sub === 3));
		expect(p.header.epoch).toBe(snap.header.epoch);
		expect(p.header.rev).toBe((snap.header.rev as number) + 1);
		expect(WorkspacePatchBody.parse(p.body).terms?.find((t) => t.addr === 't5')?.attention).toBe('done');
		// Marked unread long after its turn ended: the summary counts it, no done alert comes.
		const a2 = await until(() => c.since(before).find((g) => g.header.t === 'sub.snap' && g.header.sub === 4));
		expect((a2.header.rev as number) > (a.header.rev as number)).toBe(true);
		const set = AlertsBody.parse(a2.body);
		expect(set.summary.done).toBe(AlertsBody.parse(a.body).summary.done + 1);
		expect(set.alerts.some((x) => x.kind === 'done' && x.addr === 't5')).toBe(false);

		c.send({ t: 'req', rid: 'r2' }, { t: 'term.mark', addr: 'nope', unread: true });
		const bad = await c.find((g) => g.header.t === 'rep' && g.header.rid === 'r2');
		expect(bad.header.code).toBe('unknown-terminal');
		c.send({ t: 'req', rid: 'r3' }, { t: 'session.whatever' });
		expect((await c.find((g) => g.header.rid === 'r3')).header.code).toBe('bad-message');

		c.send({ t: 'unsub', sub: 3 });
		await wait(50);
		const n = c.got.length;
		c.send({ t: 'req', rid: 'r4' }, { t: 'term.mark', addr: 't3', pinned: true });
		await c.find((g) => g.header.rid === 'r4');
		await wait(400);
		expect(c.since(n).some((g) => g.header.t === 'sub.patch')).toBe(false);
		c.ws.close();
	});

	// t4's last turn is unseen: a client that follows nothing reads its session, and it stays unseen.
	it('answers the requests by address to a client without subscriptions, and leaves a turn unseen', async () => {
		const { token, url } = await start();
		const c = await client(url);
		c.send({ t: 'hello' }, hello(token));
		await c.find((g) => g.header.t === 'welcome');
		const ask = async (rid: string, body: Record<string, unknown>) => {
			c.send({ t: 'req', rid }, body);
			return c.find((g) => g.header.t === 'rep' && g.header.rid === rid);
		};
		const page = await ask('m1', { t: 'agent.read', addr: 't4', turns: 1 });
		expect(page.header.code).toBeUndefined();
		expect(AgentPage.parse(page.body)).toMatchObject({ addr: 't4', agent: 'claude-code', turns: [{ prompt: expect.any(String) }] });
		const sent = await ask('m2', { t: 'agent.send', addr: 't3', promptId: 'p1', text: 'hello', when: 'queue' });
		expect(sent.header.code).toBeUndefined();
		expect(AgentReceipt.parse(sent.body)).toMatchObject({ promptId: 'p1', state: 'not-sent', code: 'no-session' });
		expect((await ask('m3', { t: 'agent.receipt', promptId: 'never' })).header.code).toBe('unknown-prompt');
		expect((await ask('m4', { t: 'agent.screen', addr: 'nope' })).header.code).toBe('unknown-terminal');
		const none = await ask('m5', { t: 'term.start', cwd: 'no-such-name', agent: 'shell', startId: 's1' });
		expect(none.header.code).toBe('no-folder');
		expect(RepError.parse(none.body).folders).toContain('/home/user/notes');
		c.send({ t: 'sub', sub: 1 }, { kind: 'workspace' });
		const ws = await c.find((g) => g.header.t === 'sub.snap' && g.header.sub === 1);
		expect(WorkspaceSnap.parse(ws.body).terms.find((t) => t.addr === 't4')).toMatchObject({ attention: 'done', turn: 12, seenTurn: 11 });
		c.ws.close();
	});

	it('carries terminal frames behind type 0x01 and term.info while a terminal is watched', async () => {
		const { token, url } = await start();
		const c = await client(url);
		c.send({ t: 'hello' }, hello(token));
		await c.find((g) => g.header.t === 'welcome');
		c.send({ t: 'term.attach' }, { reqId: 'a1', addr: 't3', cols: 52, rows: 30, observe: false });
		const att = await c.find((g) => g.header.t === 'term.attached');
		expect(att.body).toMatchObject({ reqId: 'a1', streamId: 1, addr: 't3' });
		c.raw(encodeTerm(1, 0, new TextEncoder().encode('hei')));
		const echoed = await until(() => c.frames.find((f) => new TextDecoder().decode(f.payload) === 'hei'));
		expect([echoed.streamId, echoed.termKind]).toEqual([1, 0]);
		c.send({ t: 'term.watch' }, { addr: 't3', on: true });
		const info = await c.find((g) => g.header.t === 'term.info');
		expect(info.body).toMatchObject({ addr: 't3', live: true, cols: expect.any(Number), rows: expect.any(Number), isAgent: expect.any(Boolean), cwd: expect.any(String) });
		expect(TermInfo.safeParse(info.body).success).toBe(true);
		// A shell's reqId in the pages' namespace is refused, not taken for a page's request.
		c.send({ t: 'term.attach' }, { reqId: '~p:x', addr: 't3', cols: 52, rows: 30, observe: false });
		expect((await c.find((g) => g.header.t === 'error')).body).toMatchObject({ code: 'bad-message' });
		c.send({ t: 'ping' }, { n: 1 });
		expect((await c.find((g) => g.header.t === 'pong')).body).toEqual({ n: 1 });
		c.ws.close();
	});

	it('ends a link that does not speak it, and refuses v1', async () => {
		const { token, url } = await start();
		const unknown = await client(url);
		unknown.send({ t: 'hello' }, hello('not-a-token'));
		await until(() => unknown.closed());
		expect(unknown.closed()!.code).toBe(4001);

		const text = await client(url);
		text.raw(JSON.stringify({ auth: token }));
		await until(() => text.closed());
		expect(text.closed()!.code).toBe(4400);

		const first = await client(url);
		first.send({ t: 'sub', sub: 1 }, { kind: 'alerts' });
		await until(() => first.closed());
		expect(first.closed()!.code).toBe(4400);

		const split = await client(url);
		for (const b of [encodeControl({ t: 'hello', part: 0 }, new TextEncoder().encode(JSON.stringify(hello(token))), 0x02)]) split.raw(b);
		await until(() => split.closed());
		expect(split.closed()!.code).toBe(4400);

		// A client that asks only for another subprotocol is refused in the handshake.
		await expect(client(url, ['gjetr.9'])).rejects.toThrow();

		// v1 is gone (#37): a socket that asks for no subprotocol, as an app from before protocol 3, is closed at once.
		const old = await client(url, []);
		old.raw(JSON.stringify({ auth: token, device: { kind: 'phone', name: 'old' } }));
		await until(() => old.closed());
		expect(old.closed()).toEqual({ code: 4400, reason: 'protocol 3 only: update the app' });
	});
});
