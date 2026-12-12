// stdio channel to a `codex app-server` child process (NDJSON). Node only.
import { spawn } from 'node:child_process';
import type { ChannelEnd, MessageChannel } from './index.ts';

export interface StdioOptions {
	env?: NodeJS.ProcessEnv;
	cwd?: string;
	/** Receives the child's stderr, line by line (operational logging only). */
	stderr?: (line: string) => void;
}

export function stdioChannel(argv: string[], opts: StdioOptions = {}): Promise<MessageChannel> {
	const env = { ...(opts.env ?? process.env) };
	// The ChatGPT login is what makes realtime WebRTC work; an API key would switch auth.
	delete env.OPENAI_API_KEY;
	delete env.CODEX_API_KEY;
	const [cmd, ...args] = argv;
	if (!cmd) return Promise.reject(new Error('empty argv'));
	const child = spawn(cmd, args, { env, ...(opts.cwd ? { cwd: opts.cwd } : {}), stdio: ['pipe', 'pipe', 'pipe'] });
	const msgHandlers: Array<(t: string) => void> = [];
	const endHandlers: Array<(e: ChannelEnd) => void> = [];
	let ended: ChannelEnd | null = null;
	const end = (e: ChannelEnd) => {
		if (ended) return;
		ended = e;
		for (const h of endHandlers) h(e);
	};
	let buf = '';
	child.stdout.setEncoding('utf8');
	child.stdout.on('data', (d: string) => {
		buf += d;
		let i: number;
		while ((i = buf.indexOf('\n')) >= 0) {
			const line = buf.slice(0, i).trim();
			buf = buf.slice(i + 1);
			if (line) for (const h of msgHandlers) h(line);
		}
	});
	let errBuf = '';
	child.stderr.setEncoding('utf8');
	child.stderr.on('data', (d: string) => {
		errBuf += d;
		let i: number;
		while ((i = errBuf.indexOf('\n')) >= 0) {
			opts.stderr?.(errBuf.slice(0, i));
			errBuf = errBuf.slice(i + 1);
		}
	});
	child.on('exit', (code, signal) => end({ reason: `exited ${code ?? signal}` }));
	child.stdin.on('error', () => {});
	return new Promise((resolve, reject) => {
		child.once('error', (e) => {
			end({ reason: 'spawn failed', error: e });
			reject(e);
		});
		child.once('spawn', () =>
			resolve({
				send(text) {
					if (ended || child.stdin.destroyed || !child.stdin.writable) return false;
					child.stdin.write(text + '\n');
					return true;
				},
				onMessage(h) {
					msgHandlers.push(h);
				},
				onEnd(h) {
					if (ended) h(ended);
					else endHandlers.push(h);
				},
				close() {
					child.stdin.end();
					const t = setTimeout(() => child.kill('SIGTERM'), 1500);
					child.once('exit', () => clearTimeout(t));
				},
			}),
		);
	});
}
