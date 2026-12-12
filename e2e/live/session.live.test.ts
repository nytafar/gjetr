// H12 gated: call one herdr session directly. A throwaway Claude terminal (haiku) answers a spoken
// question only it can answer (its folder); the answer is read from its transcript and spoken on the call.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, makeEnv, paddedWav, startHost, startLocal, stopAll, until, type Env } from '../harness.ts';
import { callUntil } from './helpers.ts';
import { usedPercent } from './quota.ts';

const hc = (...args: string[]) => execFileSync('hc', args, { encoding: 'utf8', timeout: 60_000 });
let hasHc = true;
try {
	hc('--version');
} catch {
	hasHc = false;
}

describe.skipIf(!hasHc)('live: call a herdr session', () => {
	let e: Env;
	let skip = false;
	const name = `gl-live-${Date.now().toString(36)}`;
	let addr = '';

	beforeAll(async () => {
		const used = await usedPercent();
		if (used !== null && used > 95) {
			skip = true;
			return;
		}
		// Outside the repo: trusting a folder inside it would trust the whole repository.
		const cwd = join(homedir(), 'scratch', 'gjetr-live-sessions', name);
		mkdirSync(cwd, { recursive: true });
		addr = JSON.parse(hc('run', '--bg', '--json', '--name', name, '--no-parent', '--no-notify', '--cwd', cwd, '--', 'claude', '--model', 'haiku')).address;
		hc('wait', addr, '--timeout', '60');
		// A new folder asks whether to trust it (default: "No, exit"): pick yes for this empty folder.
		if (JSON.parse(hc('get', addr, '--json')).status?.msg === 'trust this folder') {
			hc('keys', addr, 'down', 'enter');
			hc('wait', addr, '--timeout', '30');
			await new Promise((r) => setTimeout(r, 3000)); // Claude redraws before it takes input
		}
		e = makeEnv();
		await startHost(e);
	}, 120_000);
	afterAll(async () => {
		if (e) await stopAll(e);
		if (process.env.GJETR_E2E_LOGS && e) console.log(e.logs.filter((l) => !l.includes('[codex]')).join(''));
		if (addr) {
			try {
				hc('kill', addr);
				hc('rm', addr);
			} catch {
				// already gone
			}
		}
	});

	it('the session answers and the answer is spoken', async (ctx) => {
		if (skip) return ctx.skip();
		const line = `hc:${addr}`;
		const local = await startLocal(e, ['--sim', '--fake-audio', paddedWav(e, join(ROOT, 'e2e/audio/session-folder.wav'), 2, 90)]);
		await until(async () => (await local.control({ cmd: 'status' })).state.lines.some((l) => l.id === line), 15_000, 'session line listed');
		const xs = await callUntil(e, local, (xs) => xs.some((x) => x.kind === 'said'), 90_000, line);
		await local.stop();
		const result = xs.find((x) => x.kind === 'result')?.text ?? '';
		expect(result).not.toMatch(/^Fra skjermen/); // answered from the transcript
		expect(result).toMatch(/gl-live/i);
	}, 150_000);
});
