import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runClientCommand } from '../src/clientCommands.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';
import { serve, type RunningHost } from '../src/serve.ts';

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
		expect(await runClientCommand('ask', ['--line', 'echo', 'hei', 'der'])).toBe(0);
		expect(out).toEqual(['Falsk CoS svarer: hei der']);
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

	it('local commands say when local mode is not running', async () => {
		const out = capture();
		expect(await runClientCommand('toggle', [])).toBe(1);
		expect(out[0]).toMatch(/local mode is not running/);
	});
});
