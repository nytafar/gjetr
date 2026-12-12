// The managed App Server's socket channel: send says whether the text went out, so an answer to a
// Codex request is never taken as sent on a link that is closing or gone.
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { unixSocketChannel } from '../src/session/codexSocket.ts';

async function server() {
	const sock = join(mkdtempSync(join(tmpdir(), 'gjl-sock-')), 's.sock');
	const http = createServer();
	const wss = new WebSocketServer({ server: http });
	const got: string[] = [];
	const peers: Array<import('ws').WebSocket> = [];
	wss.on('connection', (ws) => {
		peers.push(ws);
		ws.on('message', (d) => got.push(d.toString()));
	});
	await new Promise<void>((r) => http.listen(sock, r));
	return { sock, got, peers, close: () => new Promise<void>((r) => { wss.close(); http.close(() => r()); }) };
}

const until = async (f: () => boolean) => {
	for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('unixSocketChannel', () => {
	it('send is true while open, and false once closing or ended', async () => {
		const s = await server();
		const ch = await unixSocketChannel(s.sock);
		expect(ch.send('{"id":1,"result":{}}')).toBe(true);
		await until(() => s.got.length === 1);
		expect(s.got).toEqual(['{"id":1,"result":{}}']);
		ch.close();
		expect(ch.send('{"id":2,"result":{}}')).toBe(false);
		await s.close();
	});

	it('send is false after the peer went away', async () => {
		const s = await server();
		const ch = await unixSocketChannel(s.sock);
		let ended = false;
		ch.onEnd(() => (ended = true));
		await until(() => s.peers.length === 1);
		s.peers[0]!.terminate();
		await until(() => ended);
		expect(ended).toBe(true);
		expect(ch.send('{"id":3,"result":{}}')).toBe(false);
		await s.close();
	});
});
