// Local control socket (Node): one NDJSON request per connection. Used by `gjetr-live toggle|dial|hangup|ptt|status`,
// the herdr mod and tests to drive the local-mode client.
import { createConnection, createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CallClient, ClientState } from './callClient.ts';

export type LocalCommand =
	| { cmd: 'toggle' | 'dial'; line?: string }
	| { cmd: 'hangup' | 'status' }
	| { cmd: 'ptt'; down: boolean };
export type LocalReply = { ok: true; state: ClientState } | { ok: false; error: string; state?: ClientState };

const DEFAULT_LINE = 'cos';

export async function handleLocalCommand(client: CallClient, c: LocalCommand): Promise<LocalReply> {
	try {
		switch (c.cmd) {
			case 'status':
				break;
			case 'dial':
				await client.dial(c.line ?? DEFAULT_LINE);
				break;
			case 'hangup':
				await client.hangUp();
				break;
			case 'toggle':
				if (client.state.call) await client.hangUp();
				else await client.dial(c.line ?? DEFAULT_LINE);
				break;
			case 'ptt':
				if (c.down) {
					if (!client.state.call) await client.dial(DEFAULT_LINE);
					else client.setMuted(false);
				} else if (client.state.call) client.setMuted(true);
				break;
			default:
				return { ok: false, error: `unknown command` };
		}
		return { ok: true, state: client.state };
	} catch (e) {
		return { ok: false, error: e instanceof Error ? e.message : String(e), state: client.state };
	}
}

export async function serveLocalControl(client: CallClient, socketPath: string): Promise<{ close(): Promise<void> }> {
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
			void handleLocalCommand(client, cmd).then((r) => sock.end(JSON.stringify(r) + '\n'));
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

export function localControl(socketPath: string, cmd: LocalCommand, timeoutMs = 15_000): Promise<LocalReply> {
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
				resolve(JSON.parse(buf.trim()) as LocalReply);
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
