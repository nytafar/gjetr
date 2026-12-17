// WebSocket host transport (Node): protocol 3 only (design 11). A socket must ask for the `gjetr-live.3`
// subprotocol; one that asks for none (an app from before protocol 3) is closed at once, and one that asks
// only for another is refused in the handshake.
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES, type Device } from '@gjetr-live/protocol';
import { CLOSE, SUBPROTOCOL_3 } from '@gjetr-live/protocol/v3';
import type { AuthFrame } from './endpoint.ts';
import { accept3, type ServerLink3 } from './ws-host3.ts';

export type { ServerLink3, Link3Handler } from './ws-host3.ts';

export interface HostTransport {
	listen(onLink3: (link: ServerLink3) => void): Promise<{ endpoints: string[] }>;
	close(): Promise<void>;
}

export interface WsHostOptions {
	hosts: string[];
	port: number;
	path?: string;
	/** Maps a token to a device, or null to refuse. */
	authorize(token: string, hint: AuthFrame['device']): Device | null;
	pingMs?: number;
	deadMs?: number;
	authTimeoutMs?: number;
	log?: (level: 'info' | 'warn', msg: string) => void;
}

function toBytes(data: unknown): Uint8Array {
	if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data as Buffer[]));
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	const b = data as Buffer;
	return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

export function wsHostTransport(opts: WsHostOptions): HostTransport {
	const path = opts.path ?? '/v1';
	const servers: WebSocketServer[] = [];
	const timers = new Set<ReturnType<typeof setInterval>>();
	const log = opts.log ?? (() => {});

	/** When each address that tried v1 was last logged: an old app retries every few seconds. */
	const v1Logged = new Map<string, number>();

	function accept(ws: WebSocket, from: string, onLink3: (link: ServerLink3) => void) {
		if (ws.protocol !== SUBPROTOCOL_3) {
			// An app from before protocol 3 (v1 retired, #37): it is told so and let go, logged once in 10 minutes.
			const now = Date.now();
			if (now - (v1Logged.get(from) ?? 0) > 600_000) {
				if (v1Logged.size > 1000) v1Logged.clear();
				v1Logged.set(from, now);
				log('warn', `refused a connection from ${from} that does not speak protocol 3 (an app from before it?)`);
			}
			ws.close(CLOSE.protocolError, 'protocol 3 only: update the app');
			return;
		}
		accept3Ws(ws, from, onLink3);
	}

	/** A protocol 3 socket: its own handshake (accept3), and pings: no pong in time ends it. */
	function accept3Ws(ws: WebSocket, from: string, onLink3: (link: ServerLink3) => void) {
		let lastPong = Date.now();
		ws.on('pong', () => (lastPong = Date.now()));
		const ping = setInterval(() => {
			if (Date.now() - lastPong > (opts.deadMs ?? 30_000)) {
				log('warn', `connection from ${from}: no pong for ${Math.round((Date.now() - lastPong) / 1000)} s, dropping it`);
				ws.terminate();
				return;
			}
			try { ws.ping(); } catch { /* closed */ }
		}, opts.pingMs ?? 10_000);
		timers.add(ping);
		ws.on('close', () => {
			clearInterval(ping);
			timers.delete(ping);
		});
		ws.on('error', (e) => log('warn', `ws error: ${e.message}`));
		accept3(ws, from, { authorize: opts.authorize, ...(opts.authTimeoutMs !== undefined ? { authTimeoutMs: opts.authTimeoutMs } : {}), log, onLink3 }, toBytes);
	}

	return {
		async listen(onLink3) {
			const endpoints: string[] = [];
			for (const host of opts.hosts) {
				const wss = new WebSocketServer({
					host, port: opts.port, path, maxPayload: MAX_MESSAGE_BYTES,
					// Protocol 3 when the client asks for it; a client that asks only for others is refused here.
					handleProtocols: (protocols) => (protocols.has(SUBPROTOCOL_3) ? SUBPROTOCOL_3 : false),
				});
				await new Promise<void>((resolve, reject) => {
					wss.once('listening', resolve);
					wss.once('error', reject);
				});
				wss.on('connection', (ws, req) => accept(ws, req.socket.remoteAddress ?? '?', onLink3));
				servers.push(wss);
				const addr = wss.address();
				const port = typeof addr === 'object' && addr ? addr.port : opts.port;
				endpoints.push(`ws://${host.includes(':') ? `[${host}]` : host}:${port}${path}`);
			}
			return { endpoints };
		},
		async close() {
			for (const t of timers) clearInterval(t);
			await Promise.all(
				servers.map(
					(s) =>
						new Promise<void>((r) => {
							for (const c of s.clients) c.terminate();
							s.close(() => r());
						}),
				),
			);
		},
	};
}
