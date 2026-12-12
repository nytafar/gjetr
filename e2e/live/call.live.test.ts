// Live scenario 1 (level 6, uses the ChatGPT quota): a simulated phone calls the CoS through real
// GPT-Live; the spoken request is delegated once, the CoS answers, the answer is spoken back.
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, makeEnv, paddedWav, startHost, startLocal, stopAll, until, type Env } from '../harness.ts';
import { usedPercent } from './quota.ts';

function logEntries(e: Env, line = 'cos'): Array<{ kind: string; [k: string]: unknown }> {
	const dir = join(e.dir, 'state', 'log', line);
	try {
		return readdirSync(dir).sort().flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
	} catch {
		return [];
	}
}

describe('live: call the CoS', () => {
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
		const cosDir = join(ROOT, 'runs', `live-cos-${Date.now()}`);
		mkdirSync(cosDir, { recursive: true });
		for (const f of ['a.txt', 'b.txt', 'c.txt']) writeFileSync(join(cosDir, f), f);
		e = makeEnv({ cos: { cwd: cosDir } });
		await startHost(e);
		local = await startLocal(e, ['--sim', '--fake-audio', paddedWav(e, join(ROOT, 'e2e/audio/count-files.wav'), 2, 90)]);
	}, 60_000);
	afterAll(async () => {
		if (e) await stopAll(e);
		if (!skip) console.log(`quota used: ${before}% before, ${await usedPercent().catch(() => null)}% after`);
		if (process.env.GJETR_E2E_LOGS && e) console.log(e.logs.join(''));
	});

	it('hears the request, delegates once, speaks the answer', async (ctx) => {
		if (skip) return ctx.skip();
		const t0 = Date.now();
		const r = await local.control({ cmd: 'dial', line: 'cos' });
		expect(r.ok).toBe(true);
		await until(async () => (await local.control({ cmd: 'status' })).state.call?.phase === 'active', 20_000, 'media connected');
		const tConnected = Date.now() - t0;

		try {
			await until(async () => logEntries(e).find((x) => x.kind === 'delegation'), 40_000, 'delegation');
		} catch (err) {
			const st = (await local.control({ cmd: 'status' })).state;
			console.log('DIAG', JSON.stringify({ levels: await local.control({ cmd: 'levels' }), call: st.call, captions: st.captions, log: logEntries(e) }, null, 2));
			throw err;
		}
		const tDelegated = Date.now() - t0;
		await until(async () => logEntries(e).find((x) => x.kind === 'result'), 60_000, 'CoS result');
		await until(async () => logEntries(e).find((x) => x.kind === 'said'), 30_000, 'answer said');
		await new Promise((res) => setTimeout(res, 4000));
		const audio = await local.control<{ inEnergy: number; outEnergy: number; inBytes: number; outBytes: number }>({ cmd: 'levels' });
		const st = (await local.control({ cmd: 'status' })).state;
		await local.control({ cmd: 'hangup' });
		await until(async () => logEntries(e).find((x) => x.kind === 'call-end'), 10_000, 'call-end');

		const entries = logEntries(e);
		console.log(JSON.stringify({ tConnected, tDelegated, audio, captions: st.captions.map((c) => `${c.role}: ${c.text}`), log: entries.map((x) => `${x.kind}${x.text ? `: ${String(x.text).slice(0, 120)}` : ''}`) }, null, 2));
		expect(entries.filter((x) => x.kind === 'delegation')).toHaveLength(1);
		expect(st.captions.some((c) => c.role === 'user' && /file/i.test(c.text))).toBe(true);
		expect(audio.inEnergy).toBeGreaterThan(0); // the voice was heard
		expect(audio.outEnergy).toBeGreaterThan(0); // the mic was sent
	}, 120_000);
});
