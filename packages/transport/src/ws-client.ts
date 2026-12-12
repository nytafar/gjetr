// WebSocket client link using the standard WebSocket global (Node ≥ 22, browsers, Electron).
import { LinkCore, parseHostMessage, type ClientLink, type ClientMessage, type Device, type HostMessage } from '@gjetr-live/protocol';
import { parseEndpoint, type AuthFrame, type AuthReply } from './endpoint.ts';

/** The subset of the WHATWG WebSocket we use. */
export interface WebSocketLike {
	readonly readyState: number;
	binaryType?: string;
	send(data: string | Uint8Array): void;
	close(code?: number, reason?: string): void;
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number; reason: string }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
}
export type WebSocketCtor = new (url: string) => WebSocketLike;

export type Connect = (endpoint: string, device: Pick<Device, 'kind' | 'name'>) => Promise<ClientLink>;

export function wsConnect(opts: { WebSocket?: WebSocketCtor; timeoutMs?: number; after?: (ms: number, fn: () => void) => () => void } = {}): Connect {
	return (endpoint, device) =>
		new Promise<ClientLink>((resolve, reject) => {
			const { url, token } = parseEndpoint(endpoint);
			const Ctor = opts.WebSocket ?? (globalThis as unknown as { WebSocket?: WebSocketCtor }).WebSocket;
			if (!Ctor) return reject(new Error('no WebSocket available'));
			const ws = new Ctor(url);
			// Terminal frames (design 04) arrive as binary messages: as ArrayBuffer, not Blob.
			try { ws.binaryType = 'arraybuffer'; } catch { /* not settable: binary is then dropped */ }
			let link: LinkCore<HostMessage, ClientMessage> | null = null;
			let settled = false;
			const cancel = opts.after?.(opts.timeoutMs ?? 10_000, () => fail(new Error('connect timeout')));
			const fail = (e: Error) => {
				if (settled) return;
				settled = true;
				cancel?.();
				try { ws.close(); } catch { /* ignore */ }
				reject(e);
			};
			ws.onopen = () => {
				const frame: AuthFrame = { auth: token, device: { kind: device.kind, name: device.name } };
				ws.send(JSON.stringify(frame));
			};
			ws.onerror = () => fail(new Error('websocket error'));
			ws.onclose = (ev) => {
				if (!settled) return fail(new Error(`closed during connect: ${ev.code} ${ev.reason}`));
				link?.ended({ reason: ev.reason || `ws-close-${ev.code}` });
			};
			ws.onmessage = (ev) => {
				if (typeof ev.data !== 'string') {
					if (settled && ev.data instanceof ArrayBuffer) link?.deliverBinary(new Uint8Array(ev.data));
					return;
				}
				if (!settled) {
					let reply: AuthReply;
					try { reply = JSON.parse(ev.data) as AuthReply; } catch { return fail(new Error('bad auth reply')); }
					if (!reply.ok) return fail(new Error(`auth refused: ${reply.error}`));
					settled = true;
					cancel?.();
					link = new LinkCore<HostMessage, ClientMessage>(
						(msg) => ws.send(JSON.stringify(msg)),
						(reason) => ws.close(1000, reason.slice(0, 100)),
						(bytes) => ws.send(bytes),
					);
					resolve(link);
					return;
				}
				try {
					const msg = parseHostMessage(JSON.parse(ev.data));
					if (msg) link?.deliver(msg);
				} catch {
					// invalid host message: ignore (the host is the source of truth; nothing to answer)
				}
			};
		});
}
