// CodexLink's byte path in phase 2 (design 05, 5.3): a managed Codex App Server listens with
// `--listen unix://<sock>` and speaks WebSocket over that socket, one JSON-RPC message per text
// frame. Node only.
import WebSocket from 'ws';
import type { ChannelEnd, MessageChannel } from '@gjetr-live/codex';

/** Opens the socket's WebSocket. Rejects when the socket is not there or refuses. */
export function unixSocketChannel(sock: string, opts: { openTimeoutMs?: number } = {}): Promise<MessageChannel> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws+unix://${sock}:/`, { handshakeTimeout: opts.openTimeoutMs ?? 5000, maxPayload: 64 * 1024 * 1024, perMessageDeflate: false });
		const msg: Array<(t: string) => void> = [];
		const endH: Array<(e: ChannelEnd) => void> = [];
		let ended: ChannelEnd | null = null;
		const end = (e: ChannelEnd) => {
			if (ended) return;
			ended = e;
			for (const h of endH) h(e);
		};
		let opened = false;
		ws.on('message', (data, isBinary) => {
			if (isBinary) return;
			const text = data.toString();
			for (const h of msg) h(text);
		});
		ws.on('close', (code) => end({ reason: `closed ${code}` }));
		ws.on('error', (e) => {
			if (!opened) reject(e);
			end({ reason: 'error', error: e });
		});
		ws.on('open', () => {
			opened = true;
			resolve({
				// False unless the socket is open: a CLOSING socket would drop the text without a word.
				send(text) {
					if (ended || ws.readyState !== WebSocket.OPEN) return false;
					ws.send(text);
					return true;
				},
				onMessage(h) {
					msg.push(h);
				},
				onEnd(h) {
					if (ended) h(ended);
					else endH.push(h);
				},
				close() {
					ws.close();
					end({ reason: 'closed' });
				},
			});
		});
	});
}
