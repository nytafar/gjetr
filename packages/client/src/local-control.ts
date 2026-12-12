// Local control socket (Node): one NDJSON request per connection. Used by `gjetr-live toggle|dial|hangup|ptt|status`,
// the herdr mod and tests to drive the local-mode client.
import { createConnection, createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CallClient } from './callClient.ts';

import { handleLocalCommand, type LocalCommand, type LocalReply } from './commands.ts';

export { handleLocalCommand, type LocalCommand, type LocalReply };

/** `extra` answers app-specific commands (e.g. audio levels in sim mode); return undefined to fall through. */
export async function serveLocalControl(
	client: CallClient,
	socketPath: string,
	extra?: (cmd: { cmd: string } & Record<string, unknown>) => Promise<object | undefined> | object | undefined,
): Promise<{ close(): Promise<void> }> {
	mkdirSync(dirname(socketPath), { recursive: true, mode: 0o700 });
	rmSync(socketPath, { force: true });
	const server = createServer((sock) => {
		let buf = '';
		sock.setEncoding('utf8');
		sock.on('data', (d) => {
			buf += d;
			const i = buf.indexOf('\n');
			if (i < 0) return;
			let cmd: LocalCommand;
			try {
				cmd = JSON.parse(buf.slice(0, i)) as LocalCommand;
			} catch {
				sock.end(JSON.stringify({ ok: false, error: 'bad request' }) + '\n');
				return;
			}
			void (async () => {
				const special = extra ? await extra(cmd as { cmd: string } & Record<string, unknown>) : undefined;
				return special ?? (await handleLocalCommand(client, cmd));
			})().then((r) => sock.end(JSON.stringify(r) + '\n'));
		});
		sock.on('error', () => {});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(socketPath, () => resolve());
	});
	return {
		close: () =>
			new Promise<void>((r) => {
				server.close(() => r());
				rmSync(socketPath, { force: true });
			}),
	};
}

export function localControl<R = LocalReply>(socketPath: string, cmd: LocalCommand | ({ cmd: string } & Record<string, unknown>), timeoutMs = 15_000): Promise<R> {
	return new Promise((resolve, reject) => {
		const sock = createConnection(socketPath);
		let buf = '';
		const timer = setTimeout(() => {
			sock.destroy();
			reject(new Error('local control timeout'));
		}, timeoutMs);
		sock.setEncoding('utf8');
		sock.on('connect', () => sock.write(JSON.stringify(cmd) + '\n'));
		sock.on('data', (d) => (buf += d));
		sock.on('end', () => {
			clearTimeout(timer);
			try {
				resolve(JSON.parse(buf.trim()) as R);
			} catch {
				reject(new Error('bad reply from local control'));
			}
		});
		sock.on('error', (e) => {
			clearTimeout(timer);
			reject(e);
		});
	});
}
