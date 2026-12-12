// Live (level 6, uses the ChatGPT quota): the Rust local client calls the CoS through real
// GPT-Live with a WAV file as its mic. Proves its media path: ICE/DTLS with OpenAI, Opus both
// ways, the voice heard (remote audio energy) and answered (an assistant caption).
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, makeEnv, paddedWav, startHost, startLocal, stopAll, until, type Env } from '../harness.ts';
import { usedPercent } from './quota.ts';

type Levels = { inEnergy: number; outEnergy: number; inBytes: number; outBytes: number; dataEvents: number; pc: string | null };

describe('live: the Rust local client', () => {
	let e: Env;
	let local: Awaited<ReturnType<typeof startLocal>>;
	let before: number | null = null;
	let skip = false;

	beforeAll(async () => {
		before = await usedPercent();
		if (before !== null && before > 95) {
			skip = true;
			console.warn(`skipping live test: ChatGPT quota at ${before}%`);
			return;
		}
		e = makeEnv({ sessions: { hc: false } });
		await startHost(e);
		local = await startLocal(e, ['--fake-audio', paddedWav(e, join(ROOT, 'e2e/audio/hello.wav'), 2, 40)], { client: 'rust' });
	}, 60_000);
	afterAll(async () => {
		if (e) await stopAll(e);
		if (!skip) console.log(`quota used: ${before}% before, ${await usedPercent().catch(() => null)}% after`);
		if (process.env.GJETR_E2E_LOGS && e) console.log(e.logs.join(''));
	});

	it('connects media, is heard and answered', async (ctx) => {
		if (skip) return ctx.skip();
		const t0 = Date.now();
		const r = await local.control({ cmd: 'dial', line: 'cos' });
		expect(r.ok, JSON.stringify(r)).toBe(true);
		try {
			await until(async () => (await local.control({ cmd: 'status' })).state.call?.phase === 'active', 20_000, 'media connected');
		} catch (err) {
			console.log('DIAG', JSON.stringify({ status: await local.control({ cmd: 'status' }), logs: e.logs.join('') }, null, 2));
			throw err;
		}
		const tConnected = Date.now() - t0;
		const st = await until(async () => {
			const s = (await local.control({ cmd: 'status' })).state;
			return s.captions.some((c) => c.role === 'assistant' && c.final) ? s : null;
		}, 45_000, 'an assistant caption');
		await new Promise((res) => setTimeout(res, 3000));
		const levels = await local.control<Levels>({ cmd: 'levels' });
		await local.control({ cmd: 'hangup' });
		console.log(JSON.stringify({ tConnected, levels, captions: st.captions.map((c) => `${c.role}: ${c.text}`) }, null, 2));
		expect(levels.pc).toBe('connected');
		expect(levels.inBytes).toBeGreaterThan(0);
		expect(levels.inEnergy).toBeGreaterThan(0); // the voice was heard
		expect(levels.outBytes).toBeGreaterThan(0);
		expect(levels.outEnergy).toBeGreaterThan(0); // the mic was sent
		expect(st.captions.some((c) => c.role === 'user')).toBe(true); // GPT-Live heard the WAV
	}, 120_000);
});
