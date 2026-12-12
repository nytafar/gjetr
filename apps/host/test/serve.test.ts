import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clientMessage, type HostMessage } from '@gjetr-live/protocol';
import { formatEndpoint, wsConnect } from '@gjetr-live/transport';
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
async function until<T>(f: () => T | undefined, ms = 5000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = f();
		if (v) return v;
		if (Date.now() > end) throw new Error('timeout');
		await wait(20);
	}
}

describe('gjetr-live serve --fake', () => {
	it('herdr client: workspace and a terminal stream with binary frames over the WebSocket (design 04)', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const link = await wsConnect()(formatEndpoint(host.endpoints[0]!, token), { kind: 'phone', name: 'x' });
		const inbox: HostMessage[] = [];
		const frames: Uint8Array[] = [];
		link.onMessage((m) => inbox.push(m));
		link.onBinary((d) => frames.push(d));
		link.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, features: ['workspace', 'term', 'session'] }));
		const welcome = await until(() => inbox.find((m) => m.t === 'welcome'));
		expect(welcome.t === 'welcome' && welcome.features).toEqual(['workspace', 'term', 'session']);
		const ws = await until(() => inbox.find((m) => m.t === 'workspace' && m.terms.length > 0));
		expect(ws.t === 'workspace' && ws.spaces.map((s) => s.name)).toEqual(['hvelv', 'gjetr']);
		expect(welcome.t === 'welcome' && welcome.snapshot.lines.map((l) => l.id)).toContain('hc:t1');

		link.send(clientMessage({ t: 'term.attach', reqId: 'a1', addr: 't3', cols: 52, rows: 30, observe: false }));
		const att = await until(() => inbox.find((m) => m.t === 'term.attached'));
		expect(att).toMatchObject({ streamId: 1, addr: 't3' });
		link.sendBinary(new Uint8Array([1, 0, 0, 0, 0, ...new TextEncoder().encode('hei')]));
		const echoed = await until(() => frames.find((f) => new TextDecoder().decode(f.subarray(5)) === 'hei'));
		expect([...echoed.subarray(0, 5)]).toEqual([1, 0, 0, 0, 0]);
		link.send(clientMessage({ t: 'term.detach', streamId: 1 }));
		await until(() => inbox.find((m) => m.t === 'term.closed'));
		link.close();
	});

	it('a phase 1 link (no session feature) gets the workspace in the shape it can decode', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Old phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const connect = async (features: string[]) => {
			const link = await wsConnect()(formatEndpoint(host!.endpoints[0]!, token), { kind: 'phone', name: 'x' });
			const inbox: HostMessage[] = [];
			link.onMessage((m) => inbox.push(m));
			link.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, features: features as never }));
			const ws = await until(() => inbox.find((m) => m.t === 'workspace' && m.terms.length > 0));
			link.close();
			return ws.t === 'workspace' ? ws.terms : [];
		};
		const old = await connect(['workspace', 'term']);
		expect(new Set(old.map((t) => t.session))).toEqual(new Set([undefined, 'claude-code']));
		expect(old.some((t) => t.request || t.sessionWhy)).toBe(false);
		const now = await connect(['workspace', 'term', 'session']);
		expect(now.some((t) => t.session === 'codex')).toBe(true);
		expect(now.some((t) => t.request)).toBe(true);
	});

	it('a paired phone completes a call with the demo script; the log has the utterances (0600)', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const link = await wsConnect()(formatEndpoint(host.endpoints[0]!, token), { kind: 'phone', name: 'x' });
		const inbox: HostMessage[] = [];
		link.onMessage((m) => inbox.push(m));
		link.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' } }));
		const welcome = await until(() => inbox.find((m) => m.t === 'welcome'));
		// cos and echo, then the fake workspace's agent terminals.
		expect(welcome.t === 'welcome' && welcome.snapshot.lines.map((l) => l.id).slice(0, 2)).toEqual(['cos', 'echo']);

		link.send(clientMessage({ t: 'call.start', callId: 'c1', lineId: 'cos', media: { kind: 'webrtc', sdp: 'v=0 offer' } }));
		await until(() => inbox.find((m) => m.t === 'call.accepted'));
		link.send(clientMessage({ t: 'call.state', callId: 'c1', media: 'connected' }));
		const spoken = await until(() =>
			inbox.find((m) => m.t === 'event' && m.event.type === 'transcript' && m.event.role === 'assistant'), 8000);
		expect(spoken.t === 'event' && spoken.event.type === 'transcript' && spoken.event.text).toContain(DEMO_UTTERANCE);
		const done = inbox.find((m) => m.t === 'event' && m.event.type === 'delegation' && m.event.state === 'done');
		expect(done?.t === 'event' && done.event.type === 'delegation' && done.event.outcome).toBe(DEMO_OUTCOME);
		link.send(clientMessage({ t: 'call.end', callId: 'c1' }));
		await until(() => inbox.find((m) => m.t === 'call.ended'));

		const dir = join(state, 'log', 'cos');
		const file = join(dir, readdirSync(dir)[0]!);
		expect(statSync(file).mode & 0o777).toBe(0o600);
		const kinds = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l).kind);
		expect(kinds).toEqual(['call-start', 'utterance', 'handoff', 'delegation', 'result', 'speak', 'utterance', 'said', 'call-end']);
		link.close();
	}, 15000);

	it('refuses an unknown token and accepts the local token', async () => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		await expect(wsConnect()(formatEndpoint(host.endpoints[0]!, 'wrong'), { kind: 'phone', name: 'x' })).rejects.toThrow(/auth refused/);
		const local = await wsConnect()(formatEndpoint(host.endpoints[0]!, host.localToken), { kind: 'local', name: 'desk' });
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
