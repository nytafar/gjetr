// The real HcCli: runs the `hc` binary. Node only.
import { execFile } from 'node:child_process';
import type { HcCli, HcSendResult, HcTerminal } from './index.ts';

function hcRun(args: string[], timeoutMs: number, bin: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(bin, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
			if (err) reject(new Error(`hc ${args[0]}: ${stderr.trim() || err.message}`));
			else resolve(stdout);
		});
	});
}

export function realHcCli(bin = 'hc'): HcCli {
	const json = async <T>(args: string[], timeoutMs = 15_000) => JSON.parse(await hcRun([...args, '--json'], timeoutMs, bin)) as T;
	return {
		async ls() {
			const r = await json<{ terminals: HcTerminal[] }>(['ls']);
			return r.terminals;
		},
		async labels(addr) {
			return (await json<{ labels?: Record<string, string> }>(['get', addr])).labels ?? {};
		},
		async send(addr, text, o) {
			try {
				return await json<HcSendResult>(['send', '--if', 'idle', '--wait', '--timeout', String(o.timeoutS), addr, text], (o.timeoutS + 30) * 1000);
			} catch (e) {
				// hc refuses to type into a dialog or a busy agent: {"error":{"kind":"blocked"|...}}
				const kind = /"kind":"(\w+)"/.exec(String(e))?.[1];
				if (kind === 'blocked' || kind === 'working' || kind === 'busy') return { started: false, status: kind === 'busy' ? 'working' : kind };
				throw e;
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
