// The real HcCli: runs the `hc` binary. Node only. Terminals and their state come from the host's
// hc connection (HerdrState); only sending, waiting and reading go through the CLI in phase 1.
import { execFile } from 'node:child_process';
import type { HcCli, HcSendResult } from './index.ts';

function hcRun(args: string[], timeoutMs: number, bin: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
			if (err) reject(new Error(`hc ${args[0]}: ${stderr.trim() || err.message}`));
			else resolve(stdout);
		});
	});
}

/**
 * What a refused `hc send --if idle` means. hc answers `{"error":{"kind":"blocked"|"status_mismatch",
 * "message":"t7 is done, not idle"}}`. `done` (the agent finished its turn and nobody has looked yet)
 * is ready for a prompt like `idle`, but `--if` only takes idle or working: `retry` sends again
 * without it. Anything else is a refusal with the status hc gave; null when it is no refusal at all.
 */
export function sendRefusal(err: unknown): { retry: true } | HcSendResult | null {
	const s = String(err);
	const kind = /"kind":"(\w+)"/.exec(s)?.[1];
	if (kind === 'blocked' || kind === 'working') return { started: false, status: kind };
	if (kind === 'busy') return { started: false, status: 'working' };
	if (kind !== 'status_mismatch') return null;
	const status = /is (\w+), not idle/.exec(s)?.[1];
	if (status === 'done') return { retry: true };
	return { started: false, status: status ?? 'unknown' };
}

export function realHcCli(bin = 'hc'): HcCli {
	const json = async <T>(args: string[], timeoutMs = 15_000) => JSON.parse(await hcRun([...args, '--json'], timeoutMs, bin)) as T;
	return {
		async send(addr, text, o) {
			const send = (guard: string[]) =>
				json<HcSendResult>(['send', ...guard, '--wait', '--timeout', String(o.timeoutS), addr, text], (o.timeoutS + 30) * 1000);
			try {
				return await send(['--if', 'idle']);
			} catch (e) {
				const r = sendRefusal(e);
				if (!r) throw e;
				if (!('retry' in r)) return r;
			}
			try {
				return await send([]);
			} catch (e) {
				const r = sendRefusal(e);
				if (!r || 'retry' in r) throw e;
				return r;
			}
		},
		wait: (addr, o) => json(['wait', addr, '--timeout', String(o.timeoutS)], (o.timeoutS + 30) * 1000),
		screen: (addr, lines) => hcRun(['read', addr, '--lines', String(lines)], 15_000, bin),
		readFile: (machine, path) => hcRun(['file', 'read', ...(machine ? ['--on', machine] : []), path], 30_000, bin),
		async interrupt(addr) {
			await hcRun(['interrupt', addr], 15_000, bin);
		},
	};
}
