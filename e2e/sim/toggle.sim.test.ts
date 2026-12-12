// Local mode from the keyboard: `gjetr-live toggle` starts a call and stops it again (H11).
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAKE_CODEX, ROOT, makeEnv, paddedWav, startHost, startLocal, stopAll, until, type Env } from '../harness.ts';

const run = promisify(execFile);

describe('local mode toggle', () => {
	let e: Env;
	let local: Awaited<ReturnType<typeof startLocal>>;
	const cli = (...args: string[]) => run(process.execPath, [join(ROOT, 'apps/host/bin/gjetr-live.mjs'), ...args], { env: e.env }).then((r) => r.stdout.trim());

	beforeAll(async () => {
		e = makeEnv({ codex: { bin: process.execPath, args: [FAKE_CODEX, 'app-server'] }, sessions: { hc: false } });
		await startHost(e);
		local = await startLocal(e, ['--sim', '--as-local', '--socket', join(e.dir, 'run', 'local.sock'), '--fake-audio', paddedWav(e, join(ROOT, 'e2e/audio/hello.wav'), 0, 30)]);
	}, 60_000);
	afterAll(() => stopAll(e));

	it('toggle dials the CoS, status shows it, toggle hangs up', async () => {
		expect(await cli('toggle')).toMatch(/^cos: (starting|connecting|active)/);
		await until(async () => (await local.control({ cmd: 'status' })).state.call?.phase === 'connecting', 10_000, 'call accepted');
		expect(await cli('status')).toMatch(/local mode: .*"lineId":"cos"/);
		expect(await cli('ptt', 'up')).toMatch(/\(muted\)/);
		expect(await cli('toggle')).toBe('no call');
		expect((await local.control({ cmd: 'status' })).state.call).toBeNull();
	});
});
