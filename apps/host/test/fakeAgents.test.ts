// The fake host serves sessions through the real session service (fakeAgents.ts): a Claude fixture
// transcript and a recorded Codex App Server, followed over protocol 3 as the phone follows them.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionSnap3 } from '@gjetr-live/protocol/v3';
import { formatEndpoint, wsConnect3 } from '@gjetr-live/transport';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { DeviceRegistry } from '../src/devices.ts';
import { serve, type RunningHost } from '../src/serve.ts';

let host: RunningHost | null = null;
let state: string;
beforeEach(() => {
	state = mkdtempSync(join(tmpdir(), 'gjetr-live-fake-'));
	process.env.GJETR_LIVE_STATE_DIR = state;
	process.env.GJETR_LIVE_RUNTIME_DIR = join(state, 'run');
	process.env.GJETR_LIVE_CONFIG_DIR = join(state, 'config');
});
afterEach(async () => {
	await host?.stop();
	host = null;
});

describe('serve --fake: sessions through the real parser', () => {
	it('follows a Claude fixture transcript and the recorded Codex thread with its waiting approval', async () => {
		const { token } = new DeviceRegistry(join(state, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const link = await wsConnect3(formatEndpoint(host.endpoints[0]!, token), { device: { kind: 'phone', name: 'p' }, app: { name: 't', version: '0' }, caps: ['calls', 'subs'] });
		const snap = (sub: number, addr: string) => {
			const got = link.next((m) => m.header.t === 'sub.snap' && m.header.sub === sub, 5000);
			link.sub(sub, { kind: 'session', addr });
			return got.then((m) => SessionSnap3.parse(m.body));
		};
		const claude = await snap(1, 't1');
		expect(claude.agent).toBe('claude-code');
		expect(claude.turns.length).toBeGreaterThan(0);
		const codex = await snap(2, 't2');
		expect(codex).toMatchObject({ agent: 'codex', sessionKey: 'codex:6f1c2d3e-0000-4000-8000-00000000c0de:01a26b2c-6e33-72f1-8f52-4ec29f10f220' });
		const pending = codex.pending ?? (await link.next((m) => m.header.t === 'sub.patch' && m.header.sub === 2 && !!(m.body as { pending?: unknown }).pending, 5000)).body;
		expect(JSON.stringify(pending)).toContain('echo amend');
		link.close();
	});
});
