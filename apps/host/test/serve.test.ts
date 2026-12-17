import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { formatEndpoint, wsConnect3, type Got3 } from '@gjetr-live/transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { DeviceRegistry } from '../src/devices.ts';
import { DEMO_OUTCOME, DEMO_UTTERANCE } from '../src/fake.ts';
import { serve, type RunningHost } from '../src/serve.ts';

let host: RunningHost | null = null;
let state: string;
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), 'gjetr-live-host-'));
	process.env.GJETR_LIVE_STATE_DIR = state;
	process.env.GJETR_LIVE_RUNTIME_DIR = join(state, 'run');
	process.env.GJETR_LIVE_CONFIG_DIR = join(state, 'config');
});
afterEach(async () => {
	await host?.stop();
	host = null;
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(f: () => T | undefined | null, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error('timeout');
		await wait(20);
	}
}

describe('gjetr-live serve --fake', () => {
	const connect = (token: string, kind = 'phone') =>
		wsConnect3(formatEndpoint(host!.endpoints[0]!, token), { device: { kind, name: 'x' }, app: { name: 'test', version: '0' }, caps: ['calls', 'subs', 'term'] });

	it('herdr client: workspace and a terminal stream with binary frames over the WebSocket (design 04)', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const link = await connect(token);
		const inbox: Got3[] = [];
		const frames: Array<{ streamId: number; kind: number; payload: Uint8Array }> = [];
		link.on((m) => inbox.push(m));
		link.onTerm((streamId, kind, payload) => frames.push({ streamId, kind, payload }));
		expect(link.welcome.caps).toEqual(['calls', 'subs', 'term']);
		expect(link.welcome.snapshot.lines.map((l) => l.id)).toContain('hc:t1');
		link.sub(1, { kind: 'workspace' });
		const ws = await until(() => inbox.find((m) => m.header.t === 'sub.snap' && m.header.sub === 1));
		expect((ws.body as { spaces: Array<{ name: string }> }).spaces.map((s) => s.name)).toEqual(['vault', 'gjetr']);

		link.send('term.attach', { reqId: 'a1', addr: 't3', cols: 52, rows: 30, observe: false });
		const att = await until(() => inbox.find((m) => m.header.t === 'term.attached'));
		expect(att.body).toMatchObject({ streamId: 1, addr: 't3' });
		link.sendTerm(1, 0, new TextEncoder().encode('hei'));
		const echoed = await until(() => frames.find((f) => new TextDecoder().decode(f.payload) === 'hei'));
		expect([echoed.streamId, echoed.kind]).toEqual([1, 0]);
		link.send('term.detach', { streamId: 1 });
		await until(() => inbox.find((m) => m.header.t === 'term.closed'));
		link.close();
	});

	it('a paired phone completes a call with the demo script; the log has the utterances (0600)', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const link = await connect(token);
		const inbox: Got3[] = [];
		link.on((m) => inbox.push(m));
		// cos and echo, then the fake workspace's agent terminals.
		expect(link.welcome.snapshot.lines.map((l) => l.id).slice(0, 2)).toEqual(['cos', 'echo']);
		type Ev = { type: string; role?: string; text?: string; state?: string; outcome?: string };
		const event = (m: Got3) => (m.header.t === 'event' ? (m.body as { event: Ev }).event : null);

		link.send('call.start', { callId: 'c1', lineId: 'cos', media: { kind: 'webrtc', sdp: 'v=0 offer' } });
		await until(() => inbox.find((m) => m.header.t === 'call.accepted'));
		link.send('call.state', { callId: 'c1', media: 'connected' });
		const spoken = await until(() => inbox.map(event).find((e) => e?.type === 'transcript' && e.role === 'assistant'), 8000);
		expect(spoken.text).toContain(DEMO_UTTERANCE);
		const done = inbox.map(event).find((e) => e?.type === 'delegation' && e.state === 'done');
		expect(done?.outcome).toBe(DEMO_OUTCOME);
		link.send('call.end', { callId: 'c1' });
		await until(() => inbox.find((m) => m.header.t === 'call.ended'));

		const dir = join(state, 'log', 'cos');
		const file = join(dir, readdirSync(dir)[0]!);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const kinds = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).kind);
		expect(kinds).toEqual(['call-start', 'utterance', 'handoff', 'delegation', 'result', 'speak', 'utterance', 'said', 'call-end']);
		link.close();
	}, 15000);

	it('refuses an unknown token and accepts the local token', async () => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		await expect(connect('wrong')).rejects.toThrow(/auth refused/);
		const local = await connect(host.localToken, 'local');
		local.close();
	});

	it('keeps the local token across a restart, so local clients can reconnect', async () => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const first = host.localToken;
		await host.stop();
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		expect(host.localToken).toBe(first);
	});
});
