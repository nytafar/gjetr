// Live scenario 3: hang up, call again; the voice remembers the previous call (seed from the log).
// Live scenario 4: the CoS answers a status question about hc terminals.
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOT, makeEnv, paddedWav, startHost, startLocal, stopAll, type Env } from '../harness.ts';
import { callUntil } from './helpers.ts';
import { usedPercent } from './quota.ts';

const audio = (e: Env, name: string) => paddedWav(e, join(ROOT, 'e2e/audio', `${name}.wav`), 2, 90);
const said = (role: string) => (xs: Array<{ kind: string; role?: string }>) => xs.some((x) => x.kind === 'utterance' && x.role === role);

describe('live: continuity and CoS', () => {
	let e: Env;
	let skip = false;

	beforeAll(async () => {
		const used = await usedPercent();
		if (used !== null && used > 95) {
			skip = true;
			return;
		}
		e = makeEnv();
		await startHost(e);
	}, 60_000);
	afterAll(async () => {
		if (e) await stopAll(e);
	});

	it('scenario 3: the second call knows the code word from the first', async (ctx) => {
		if (skip) return ctx.skip();
		let local = await startLocal(e, ['--sim', '--fake-audio', audio(e, 'remember')]);
		await callUntil(e, local, (xs) => said('user')(xs) && said('assistant')(xs), 40_000);
		await local.stop();
		local = await startLocal(e, ['--sim', '--fake-audio', audio(e, 'recall')]);
		const second = await callUntil(e, local, (xs) => xs.some((x) => (x.kind === 'utterance' && x.role === 'assistant') || x.kind === 'said'), 60_000);
		await local.stop();
		const heard = second.filter((x) => (x.kind === 'utterance' && x.role === 'assistant') || x.kind === 'result').map((x) => x.text ?? '').join(' ');
		expect(heard).toMatch(/bl[åa]b[æa]r/i);
	}, 150_000);

	it('scenario 4: the CoS answers how many terminals run in hc', async (ctx) => {
		if (skip) return ctx.skip();
		const local = await startLocal(e, ['--sim', '--fake-audio', audio(e, 'terminals')]);
		const xs = await callUntil(e, local, (xs) => xs.some((x) => x.kind === 'said'), 80_000);
		await local.stop();
		const result = xs.find((x) => x.kind === 'result');
		expect(result?.text).toMatch(/\d|ingen|en |to |tre |fire |fem /i);
		expect(xs.filter((x) => x.kind === 'delegation')).toHaveLength(1);
	}, 120_000);
});
