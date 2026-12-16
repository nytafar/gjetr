// WebSocket host transport (Node). First frame authenticates; then protocol JSON messages.
import type { IncomingMessage } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
	hostMessage,
	LinkCore,
	MAX_MESSAGE_BYTES,
	parseClientMessage,
	ProtocolError,
	type ClientMessage,
	type Device,
	type HostMessage,
	type ServerLink,
} from '@gjetr-live/protocol';
import { SUBPROTOCOL_3 } from '@gjetr-live/protocol/v3';
import type { AuthFrame, AuthReply } from './endpoint.ts';
import { accept3, type ServerLink3 } from './ws-host3.ts';

export type { ServerLink3, Link3Handler } from './ws-host3.ts';

export interface HostTransport {
	/** `onLink3`: protocol 3 links (design 11); left out, a socket asking for it is answered as v1's. */
	listen(onLink: (link: ServerLink, device: Device) => void, onLink3?: (link: ServerLink3) => void): Promise<{ endpoints: string[] }>;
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

	function accept(ws: WebSocket, req: IncomingMessage, onLink: (link: ServerLink, device: Device) => void, onLink3?: (link: ServerLink3) => void) {
		const from = req.socket.remoteAddress ?? '?';
		if (ws.protocol === SUBPROTOCOL_3 && onLink3) return accept3Ws(ws, from, onLink3);
		let authed = false;
		let who: string | null = null;
		let since = 0;
		const authTimer = setTimeout(() => ws.close(4401, 'auth timeout'), opts.authTimeoutMs ?? 10_000);
		let link: LinkCore<ClientMessage, HostMessage> | null = null;
		let lastPong = Date.now();
		ws.on('pong', () => (lastPong = Date.now()));
		const ping = setInterval(() => {
			if (Date.now() - lastPong > (opts.deadMs ?? 30_000)) {
				log('warn', `${who ?? `connection from ${from}`}: no pong for ${Math.round((Date.now() - lastPong) / 1000)} s, dropping it`);
				ws.terminate();
				return;
			}
			try { ws.ping(); } catch { /* closed */ }
		}, opts.pingMs ?? 10_000);
		timers.add(ping);
		ws.on('close', (code, reason) => {
			clearTimeout(authTimer);
			clearInterval(ping);
			timers.delete(ping);
			if (who) log('info', `${who} disconnected after ${Math.round((Date.now() - since) / 1000)} s (${code}${reason.length ? ` ${reason.toString()}` : ''})`);
			link?.ended({ reason: reason.toString() || `ws-close-${code}` });
		});
		ws.on('error', (e) => log('warn', `ws error: ${e.message}`));
		ws.on('message', (data, isBinary) => {
			if (isBinary) {
				// Terminal frames (design 04, 4.4); before auth they mean nothing.
				if (authed) link?.deliverBinary(toBytes(data));
				return;
			}
			const text = data.toString();
			if (!authed) {
				let frame: AuthFrame;
				try { frame = JSON.parse(text) as AuthFrame; } catch { ws.close(4400, 'bad auth frame'); return; }
				const device = typeof frame.auth === 'string' ? opts.authorize(frame.auth, frame.device) : null;
				if (!device) {
					const reply: AuthReply = { ok: false, error: 'unknown token' };
					ws.send(JSON.stringify(reply));
					ws.close(4401, 'unauthorized');
					log('warn', `refused a connection from ${from} with an unknown token`);
					return;
				}
				authed = true;
				clearTimeout(authTimer);
				const reply: AuthReply = { ok: true, deviceId: device.id };
				ws.send(JSON.stringify(reply));
				link = new LinkCore<ClientMessage, HostMessage>(
					(msg) => ws.send(JSON.stringify(msg)),
					(reason) => ws.close(1000, reason.slice(0, 100)),
					(bytes) => ws.send(bytes, { binary: true }),
				);
				who = `device ${device.name} (${device.kind})`;
				since = Date.now();
				log('info', `${who} connected from ${from}`);
				onLink(link, device);
				return;
			}
			try {
				const msg = parseClientMessage(JSON.parse(text));
				if (msg) link?.deliver(msg);
			} catch (e) {
				const message = e instanceof ProtocolError ? e.message : 'invalid JSON';
				ws.send(JSON.stringify(hostMessage({ t: 'error', code: 'bad-message', message, fatal: false })));
			}
		});
	}

	/** A protocol 3 socket: its own handshake (accept3), the same pings as v1's. */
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
		async listen(onLink, onLink3) {
			const endpoints: string[] = [];
			for (const host of opts.hosts) {
				const wss = new WebSocketServer({
					host, port: opts.port, path, maxPayload: MAX_MESSAGE_BYTES,
					// Protocol 3 when the client asks for it and the host serves it; any other ask is v1's socket.
					handleProtocols: (protocols) => (onLink3 && protocols.has(SUBPROTOCOL_3) ? SUBPROTOCOL_3 : false),
				});
				await new Promise<void>((resolve, reject) => {
					wss.once('listening', resolve);
					wss.once('error', reject);
				});
				wss.on('connection', (ws, req) => accept(ws, req, onLink, onLink3));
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
