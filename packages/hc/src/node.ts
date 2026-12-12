// The real HcSpawn: a child process (`hc connect`). Node only.
import { spawn } from 'node:child_process';
import type { HcProcess, HcSpawn } from './client.ts';

export const spawnHc: HcSpawn = (argv): HcProcess => {
	const [bin, ...args] = argv;
	const child = spawn(bin ?? 'hc', args, { stdio: ['pipe', 'pipe', 'pipe'] });
	const exits: Array<(e: { code: number | null; signal: string | null; error?: Error }) => void> = [];
	let exited = false;
	const exit = (e: { code: number | null; signal: string | null; error?: Error }) => {
		if (exited) return;
		exited = true;
		for (const h of exits) h(e);
	};
	child.on('error', (error) => exit({ code: null, signal: null, error }));
	child.on('close', (code, signal) => exit({ code, signal }));
	child.stdin.on('error', () => {}); // EPIPE after the core went: the exit says why
	return {
		write(data) {
			if (!exited && child.stdin.writable) child.stdin.write(data);
		},
		end() {
			child.stdin.end();
		},
		kill() {
			child.kill();
		},
		onStdout(h) {
			child.stdout.on('data', (d: Buffer) => h(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));
		},
		onStderr(h) {
			child.stderr.on('data', (d: Buffer) => h(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));
		},
		onExit(h) {
			exits.push(h);
		},
	};
};
