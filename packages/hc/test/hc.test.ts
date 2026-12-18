import { describe, expect, it } from 'vitest';
import { fakeClock } from '@gjetr-live/protocol';
import { encodeHcFrame, HcFrameDecoder, HcFrameKind, hcClient, HcError, type HcEvent, type HcSpawn } from '../src/index.ts';
import { fakeCore, parseRecording } from '../src/testing/index.ts';

const flush = async (n = 20) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};
const term = (address: string, extra: Record<string, unknown> = {}) => ({
	address, argv: ['claude'], cwd: '/w', state: 'live', labels: {}, status: null, reported: false, turn: 0, title: '', ...extra,
});
const bytes = (s: string) => new TextEncoder().encode(s);
const str = (b: Uint8Array) => new TextDecoder().decode(b);

async function open(core = fakeCore({ terminals: [term('t1')] }), clock = fakeClock()) {
	const hc = hcClient({ spawn: core.spawn, clock });
	await flush();
	return { hc, core, clock };
}

describe('frame decoder', () => {
	it('reads frames split anywhere and several per chunk, after the plain lines', () => {
		const got: string[] = [];
		const d = new HcFrameDecoder({
			line: (l) => { got.push(`line:${l}`); d.startFrames(); },
			frame: (f) => got.push(`${f.channel}/${f.kind}:${str(f.payload)}`),
			error: (e) => got.push(`error:${e.message}`),
		});
		const all = new Uint8Array([...bytes('banner {"id":1}\n'), ...encodeHcFrame(3, 0, 'abc'), ...encodeHcFrame(0, 0, '{"x":1}'), ...encodeHcFrame(5, 2)]);
		for (let i = 0; i < all.length; i += 3) d.push(all.subarray(i, i + 3));
		expect(got).toEqual(['line:banner {"id":1}', '3/0:abc', '0/0:{"x":1}', '5/2:']);
	});
});

describe('HcClient', () => {
	it('opens with hello and answers requests; errors carry the core kind', async () => {
		const { hc } = await open();
		expect(hc.state).toBe('open');
		expect(hc.hello?.features).toContain('automatic_input');
		expect(await hc.request('doc.get', { name: 'nope' })).toEqual({ value: null, version: 0 });
		const e = await hc.request('terminal.get', { terminal: 't9' }).catch((x: unknown) => x);
		expect(e).toBeInstanceOf(HcError);
		expect((e as HcError).kind).toBe('not_found');
	});

	it('rejects at once while not connected', async () => {
		const core = fakeCore({ silent: true });
		const hc = hcClient({ spawn: core.spawn, clock: fakeClock() });
		const e = await hc.request('terminal.list').catch((x: unknown) => x);
		expect((e as HcError).kind).toBe('disconnected');
	});

	it('gives up on a silent hello and tries again with backoff', async () => {
		const core = fakeCore({ silent: true });
		const clock = fakeClock();
		const hc = hcClient({ spawn: core.spawn, clock, helloTimeoutMs: 1000, minBackoffMs: 500, maxBackoffMs: 2000 });
		await flush();
		clock.advance(1000);
		await flush();
		expect(hc.state).toBe('connecting');
		expect(core.spawns()).toBe(1);
		clock.advance(500);
		expect(core.spawns()).toBe(2);
		clock.advance(1000);
		await flush();
		clock.advance(999);
		expect(core.spawns()).toBe(2);
		clock.advance(1);
		expect(core.spawns()).toBe(3);
		hc.close();
	});

	it('subscribes, follows events, and subscribes again with a fresh snapshot after the core restarts', async () => {
		const { hc, core, clock } = await open();
		const seen: string[] = [];
		hc.subscribe({}, {
			snapshot: (seq, ts) => seen.push(`snapshot ${ts.length}`),
			event: (ev: HcEvent) => seen.push(`${ev.type} ${ev.terminal ?? ''}`),
			missed: (seq, ts) => seen.push(`missed ${ts.length}`),
		});
		await flush();
		core.emit('turn', 't1', { turn: 1, state: 'done' });
		core.emit('doc', undefined, { name: 'herdr-app', version: 2 });
		core.missed();
		await flush();
		expect(seen).toEqual(['snapshot 1', 'turn t1', 'doc ', 'missed 1']);
		core.kill();
		await flush();
		expect(hc.state).toBe('connecting');
		clock.advance(1000);
		await flush();
		expect(hc.state).toBe('open');
		expect(seen.at(-1)).toBe('snapshot 1');
		// Credit flows on the event channel: the first grant goes up front.
		expect(core.calls.filter((c) => c.method === 'events.subscribe')).toHaveLength(2);
	});

	it('ends a connection whose event channel goes silent', async () => {
		const { hc, core, clock } = await open(fakeCore(), fakeClock());
		hc.subscribe({}, { snapshot() {}, event() {}, missed() {} });
		await flush();
		clock.advance(30_000);
		core.heartbeat();
		await flush();
		clock.advance(30_000);
		expect(hc.state).toBe('open');
		clock.advance(19_999);
		expect(hc.state).toBe('open');
		clock.advance(1);
		expect(hc.state).toBe('connecting');
		expect(core.spawns()).toBe(1);
	});

	it('attaches: the first paint is never lost, credit goes to the core, keys come back', async () => {
		const paint = [{ kind: HcFrameKind.Data, payload: bytes('\x1b[2Jfirst paint') }, { kind: HcFrameKind.Data, payload: bytes(' more') }];
		const core = fakeCore({ terminals: [term('t1')], recordings: { t1: paint } });
		const { hc } = await open(core);
		const s = await hc.attach({ terminal: 't1', cols: 50, rows: 20 });
		expect(s.automaticInput).toBe(true);
		await flush(); // frames arrive before anyone listens
		const got: string[] = [];
		s.listen({ data: (b) => got.push(str(b)), resize: () => got.push('resize'), close: (i) => got.push(`close ${i.reason}`) });
		expect(got).toEqual(['\x1b[2Jfirst paint', ' more']);
		s.credit(1234);
		s.send(HcFrameKind.Data, bytes('ls\r'));
		await flush();
		expect(core.credited.get('t1')).toBe(1234);
		expect(core.input.map((i) => str(i.payload))).toEqual(['ls\r']);
		core.closeStreams('t1', { reason: 'exited', exit_code: 0, signal: null });
		await flush();
		expect(got.at(-1)).toBe('close exited');
	});

	it('holds DATA past the credit until the viewer gives more', async () => {
		const big = new Uint8Array(200 * 1024).fill(65);
		const core = fakeCore({ terminals: [term('t1')], recordings: { t1: [{ kind: 0, payload: big }, { kind: 0, payload: big }] } });
		const { hc } = await open(core);
		const s = await hc.attach({ terminal: 't1', cols: 50, rows: 20 });
		let n = 0;
		s.listen({ data: (b) => (n += b.length), resize() {}, close() {} });
		await flush();
		expect(n).toBe(200 * 1024);
		s.credit(200 * 1024);
		await flush();
		expect(n).toBe(400 * 1024);
	});

	it('closes streams when the connection goes, and detaches with CLOSE', async () => {
		const { hc, core } = await open();
		const a = await hc.attach({ terminal: 't1', cols: 50, rows: 20 });
		const b = await hc.attach({ terminal: 't1', cols: 50, rows: 20, observe: true });
		const got: string[] = [];
		a.listen({ data() {}, resize() {}, close: (i) => got.push(`a ${i.reason}`) });
		b.listen({ data() {}, resize() {}, close: (i) => got.push(`b ${i.reason}`) });
		a.close();
		await flush();
		expect(core.input.map((i) => i.kind)).toEqual([HcFrameKind.Close]);
		core.kill();
		await flush();
		expect(got).toEqual(['b connection-lost']);
	});

	it('refuses an unknown terminal with not_found', async () => {
		const { hc } = await open();
		const e = await hc.attach({ terminal: 't404', cols: 1, rows: 1 }).catch((x: unknown) => x);
		expect((e as HcError).kind).toBe('not_found');
	});

	it('reads recording files', () => {
		const file = new Uint8Array([...encodeHcFrame(7, 0, 'a'), ...encodeHcFrame(7, 3, new Uint8Array([52, 0, 30, 0]))]);
		const frames = parseRecording(file, [0, 40]);
		expect(frames.map((f) => [f.kind, f.atMs])).toEqual([[0, 0], [3, 40]]);
	});

	it('takes a spawn that fails to start as a lost connection', async () => {
		const spawn: HcSpawn = () => {
			const exits: Array<(e: { code: null; signal: null; error: Error }) => void> = [];
			void Promise.resolve().then(() => exits.forEach((h) => h({ code: null, signal: null, error: new Error('ENOENT') })));
			return { write() {}, end() {}, kill() {}, onStdout() {}, onStderr() {}, onExit: (h) => void exits.push(h) };
		};
		const hc = hcClient({ spawn, clock: fakeClock() });
		await flush();
		expect(hc.state).toBe('connecting');
		hc.close();
		expect(hc.state).toBe('closed');
	});
});

describe('close', () => {
	it('leaves no timer once herdr-core has exited, so the host can exit at once', async () => {
		const { hc, clock } = await open();
		hc.close();
		await flush();
		expect(clock.pending()).toBe(0);
	});

	it('kills herdr-core if it is still there after the grace', async () => {
		let killed = 0;
		const spawn: HcSpawn = (argv) => {
			const p = core.spawn(argv);
			return { ...p, end() { /* stays */ }, kill() { killed++; p.kill(); } };
		};
		const core = fakeCore({ terminals: [term('t1')] });
		const clock = fakeClock();
		const hc = hcClient({ spawn, clock });
		await flush();
		hc.close();
		clock.advance(999);
		expect(killed).toBe(0);
		clock.advance(1);
		expect(killed).toBe(1);
	});
});
