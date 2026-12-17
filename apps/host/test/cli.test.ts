import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClientCommand } from '../src/clientCommands.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { serve, type RunningHost } from '../src/serve.ts';
import { DeviceRegistry } from '../src/devices.ts';
import { formatEndpoint, wsConnect3 } from '@gjetr-live/transport';

let host: RunningHost | null = null;
beforeEach(() => {
	const state = mkdtempSync(join(tmpdir(), 'gjetr-live-cli-'));
	process.env.GJETR_LIVE_STATE_DIR = state;
	process.env.GJETR_LIVE_RUNTIME_DIR = join(state, 'run');
	process.env.GJETR_LIVE_CONFIG_DIR = join(state, 'config');
});
afterEach(async () => {
	await host?.stop();
	host = null;
	vi.restoreAllMocks();
});

function capture() {
	const out: string[] = [];
	vi.spyOn(console, 'log').mockImplementation((s: unknown) => void out.push(String(s)));
	vi.spyOn(console, 'error').mockImplementation((s: unknown) => void out.push(`ERR ${String(s)}`));
	return out;
}

describe('gjetr-live cli', () => {
	it('ask prints the answer from the line', async () => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const out = capture();
		expect(await runClientCommand('ask', ['--line', 'echo', 'hello', 'there'])).toBe(0);
		expect(out).toEqual(['Fake CoS answers: hello there']);
	});

	it('status shows the host and its lines; fails without a host', async () => {
		let out = capture();
		expect(await runClientCommand('status', [])).toBe(1);
		expect(out[0]).toMatch(/^host: not running/);
		vi.restoreAllMocks();
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		out = capture();
		expect(await runClientCommand('status', [])).toBe(0);
		expect(out[0]).toMatch(/^host: /);
		expect(out.some((l) => l.includes('cos'))).toBe(true);
	});

	// t2's Codex replays a recorded 0.174 approval (fakeAgents.ts) through the host's real session service.
	it('pending lists the cards; answer approves with the lasting option once, and the request is gone after', async () => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		let out = capture();
		expect(await runClientCommand('pending', ['t2'])).toBe(0);
		const id = '6f1c2d3e-0000-4000-8000-00000000c0de:1:0';
		expect(out[0]).toBe(`t2 (api)  ${id}  codex-command: /usr/bin/bash -lc 'echo amend >> /rig/count && echo 42'`);
		expect(out.join('\n')).toContain(`answer: gjetr-live answer t2 ${id} approve|deny [--once]`);
		vi.restoreAllMocks();
		out = capture();
		expect(await runClientCommand('pending', ['--json'])).toBe(0);
		expect((JSON.parse(out.join('\n')) as Array<{ addr: string }>).map((w) => w.addr)).toContain('t2');
		vi.restoreAllMocks();
		out = capture();
		expect(await runClientCommand('answer', ['t2', 'other', 'approve'])).toBe(1);
		expect(await runClientCommand('answer', ['t2', id, 'maybe'])).toBe(2);
		expect(await runClientCommand('answer', ['t2', id, 'approve'])).toBe(0);
		expect(await runClientCommand('answer', ['t2', id, 'deny'])).toBe(1);
		expect(out).toEqual(['ERR Already answered', 'ERR usage: gjetr-live answer <addr> <requestId> approve|deny [--once]', 'sent: Allow always (acceptWithExecpolicyAmendment)', 'ERR Already answered']);
	});

	// A fresh fake host replays the same request: --once and deny each get their own.
	it.each([
		[['approve', '--once'], 'sent: Allow (accept)'],
		[['deny'], 'sent: Deny (decline)'],
	])('answer %j sends %s', async (how, sent) => {
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const out = capture();
		expect(await runClientCommand('answer', ['t2', '6f1c2d3e-0000-4000-8000-00000000c0de:1:0', ...how])).toBe(0);
		expect(out).toEqual([sent]);
	});

	it('answer exits 3 when requireTap is on: only a paired phone or watch answers then', async () => {
		const { token } = new DeviceRegistry(join(process.env.GJETR_LIVE_STATE_DIR!, 'devices.json')).add('Test phone', 'phone');
		host = await serve({ fake: true, hosts: ['127.0.0.1'], port: 0, config: DEFAULT_CONFIG, log: () => {} });
		const phone = await wsConnect3(formatEndpoint(host.endpoints[0]!, token), { device: { kind: 'phone', name: 'p' }, app: { name: 't', version: '0' }, caps: ['calls'] });
		const set = phone.next((m) => m.header.t === 'ack', 5000);
		phone.send('host.setting', { reqId: 'tap', requireTap: true });
		await set;
		phone.close();
		const out = capture();
		expect(await runClientCommand('answer', ['t2', '6f1c2d3e-0000-4000-8000-00000000c0de:1:0', 'approve'])).toBe(3);
		expect(out[0]).toMatch(/^ERR /);
	});
});
