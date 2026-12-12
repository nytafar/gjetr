// Level 5: real host + fake-codex + headless Electron with a WAV mic. Proves signalling, not sound.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAKE_CODEX, ROOT, makeEnv, paddedWav, readDump, startHost, startLocal, stopAll, until, type Env } from '../harness.ts';

const WAV = join(ROOT, 'e2e/audio/count-files.wav');
const UTTERANCE = 'Hvor mange filer er det her?';

describe('simulated phone call', () => {
	let e: Env;
	let dump: string;
	let local: Awaited<ReturnType<typeof startLocal>>;

	beforeAll(async () => {
		e = makeEnv({ codex: { bin: process.execPath, args: [FAKE_CODEX, 'app-server'] }, sessions: { hc: false } });
		dump = join(e.dir, 'codex-dump.jsonl');
		e.env.FAKE_CODEX_DUMP = dump;
		e.env.FAKE_CODEX_SCRIPT = UTTERANCE;
		await startHost(e);
		local = await startLocal(e, ['--sim', '--fake-audio', paddedWav(e, WAV, 0, 30)]);
	}, 60_000);
	afterAll(async () => {
		await stopAll(e);
		if (process.env.GJETR_E2E_LOGS) console.log(e.logs.join(''));
	});

	it('dials, relays SDP, shows the transcript, delegates to the CoS and hangs up cleanly', async () => {
		const r = await local.control({ cmd: 'dial', line: 'cos' });
		expect(r.ok).toBe(true);

		const start = await until(async () => readDump(dump).find((m) => m.method === 'thread/realtime/start'), 15_000, 'realtime/start');
		const offer: string = start.params.transport.sdp;
		expect(offer).toContain('a=candidate:');
		expect(offer).toMatch(/m=application .*webrtc-datachannel/);
		expect(start.params.clientManagedHandoffs).toBe(true);

		// The answer was set without error; the call stays up while ICE tries.
		const s = await until(async () => {
			const st = (await local.control({ cmd: 'status' })).state;
			return st.call && st.call.phase !== 'starting' ? st : null;
		}, 10_000, 'call accepted');
		expect(s.lastError).toBeNull();
		const lv = await local.control<{ pc: string }>({ cmd: 'levels' });
		expect(['new', 'connecting', 'checking', 'disconnected']).toContain(lv.pc);

		const caps = await until(async () => {
			const st = (await local.control({ cmd: 'status' })).state;
			return st.captions.find((c) => c.role === 'user' && c.final) ? st.captions : null;
		}, 10_000, 'user caption');
		expect(caps.find((c) => c.role === 'user')?.text).toBe(UTTERANCE);

		const turn = await until(async () => readDump(dump).find((m) => m.method === 'turn/start' && m.params?.clientUserMessageId), 10_000, 'CoS turn');
		expect(turn.params.input[0].text).toContain(UTTERANCE);

		const h = await local.control({ cmd: 'hangup' });
		expect(h.state.call).toBeNull();
		await until(async () => readDump(dump).some((m) => m.method === 'thread/realtime/stop'), 5_000, 'realtime/stop');
	}, 60_000);
});
