import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { until, type Env, type LocalApp } from '../harness.ts';

export type Entry = { kind: string; text?: string; role?: string; callId?: string; [k: string]: unknown };

export function logEntries(e: Env, line = 'cos'): Entry[] {
	const dir = join(e.dir, 'state', 'log', line.replace(/[^A-Za-z0-9._-]/g, '_'));
	try {
		return readdirSync(dir).sort().flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Entry));
	} catch {
		return [];
	}
}

/** Dials, waits for media, then until `done` holds over the log; hangs up. Returns the call's log slice and captions. */
export async function callUntil(e: Env, local: LocalApp, done: (entries: Entry[]) => boolean, timeoutMs: number, line = 'cos') {
	const start = logEntries(e, line).length;
	const r = await local.control({ cmd: 'dial', line });
	expect(r.ok).toBe(true);
	await until(async () => (await local.control({ cmd: 'status' })).state.call?.phase === 'active', 20_000, 'media connected');
	try {
		await until(async () => done(logEntries(e, line).slice(start)), timeoutMs, 'call goal');
		await new Promise((res) => setTimeout(res, 3000));
	} finally {
		const st = (await local.control({ cmd: 'status' })).state;
		await local.control({ cmd: 'hangup' });
		await until(async () => logEntries(e, line).slice(start).find((x) => x.kind === 'call-end'), 10_000, 'call-end').catch(() => null);
		const entries = logEntries(e, line).slice(start);
		console.log(JSON.stringify({ captions: st.captions.map((c) => `${c.role}: ${c.text}`), log: entries.map((x) => `${x.kind}${x.text ? `: ${String(x.text).slice(0, 160)}` : ''}`) }, null, 2));
	}
	return logEntries(e, line).slice(start);
}
