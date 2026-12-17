// A protocol 3 socket on the host (design 11, sections 2 and 7): binary messages only; the first is a
// one-part `hello` with the device's token, within the auth timeout; after it, the parts of long bodies are
// put back together and every message goes to the link's handler. Deflate is not offered, so a flagged
// message ends the link.
import type { WebSocket } from 'ws';
import type { Device } from '@gjetr-live/protocol';
import {
	bodyJson,
	CLOSE,
	decodeTransport,
	encodeControlParts,
	encodeJson,
	FLAG_DEFLATE,
	FLAG_MORE,
	HelloBody,
	Parts,
	WireError,
	type Header,
	type Transport,
} from '@gjetr-live/protocol/v3';
import type { AuthFrame } from './endpoint.ts';

type HelloBody = import('zod').infer<typeof HelloBody>;

export interface Link3Handler {
	/** A whole control message (its parts joined): the header, and the body's bytes. */
	control(header: Header, body: Uint8Array): void;
	/** A terminal frame as v1's: `[streamId u32 LE][kind][payload]`. */
	term(frame: Uint8Array): void;
	ended(reason: string): void;
}

export interface ServerLink3 {
	readonly hello: HelloBody;
	readonly device: Device;
	/** A control message; a body that is not bytes goes as JSON; a long body goes in parts. */
	send(header: Header, body?: Uint8Array | unknown): void;
	/** A terminal frame as v1's (the type byte is put in front). */
	sendTerm(frame: Uint8Array): void;
	close(code: number, reason: string): void;
	/** Set once, right away: nothing is buffered before it. */
	on(h: Link3Handler): void;
}

export interface Accept3Options {
	authorize(token: string, hint: AuthFrame['device']): Device | null;
	authTimeoutMs?: number;
	log: (level: 'info' | 'warn', msg: string) => void;
	onLink3(link: ServerLink3): void;
}

const enc = new TextEncoder();

/** Handles one socket that chose `gjetr-live.3`; the caller keeps its ping timer. */
/** A close reason within WebSocket's 123 bytes (UTF-8): `ws.close` throws past them. */
export function closeReason(why: string): string {
	let out = why.slice(0, 100);
	while (enc.encode(out).length > 123) out = out.slice(0, -1);
	return out;
}

export function accept3(ws: WebSocket, from: string, o: Accept3Options, toBytes: (d: unknown) => Uint8Array): void {
	const shut = (code: number, why: string) => {
		try {
			ws.close(code, closeReason(why));
		} catch {
			ws.terminate();
		}
	};
	let handler: Link3Handler | null = null;
	let link: ServerLink3 | null = null;
	let who: string | null = null;
	let since = 0;
	// What a client sends is short (a prompt, a request): a body past 1 MiB ends the link.
	const parts = new Parts(1024 * 1024);
	// No hello in time: the socket goes at once (a peer that never answers a close would hold it 30 s more).
	const authTimer = setTimeout(() => ws.terminate(), o.authTimeoutMs ?? 10_000);
	const refuse = (why: string) => {
		o.log('warn', `${who ?? `connection from ${from}`}: ${why}; closing it`);
		shut(CLOSE.protocolError, why);
	};

	ws.on('close', (code, reason) => {
		clearTimeout(authTimer);
		if (who) o.log('info', `${who} disconnected after ${Math.round((Date.now() - since) / 1000)} s (${code}${reason.length ? ` ${reason.toString()}` : ''})`);
		handler?.ended(reason.toString() || `ws-close-${code}`);
	});

	function first(m: Transport): void {
		if (m.kind !== 'control' || m.header.t !== 'hello') return refuse('the first message is not hello');
		if (m.flags & (FLAG_MORE | FLAG_DEFLATE) || 'part' in m.header) return refuse('hello comes whole and plain');
		let hello: HelloBody;
		try {
			hello = HelloBody.parse(bodyJson(m.body));
		} catch {
			return refuse('a hello that does not parse');
		}
		const device = o.authorize(hello.token, { kind: hello.device.kind, name: hello.device.name } as AuthFrame['device']);
		if (!device) {
			o.log('warn', `refused a connection from ${from} with an unknown token`);
			for (const p of encodeJson({ t: 'error' }, { code: 'not-paired', message: 'unknown token', fatal: true })) ws.send(p, { binary: true });
			shut(CLOSE.notPaired, 'not paired');
			return;
		}
		clearTimeout(authTimer);
		who = `device ${device.name} (${device.kind}, protocol 3)`;
		since = Date.now();
		o.log('info', `${who} connected from ${from}`);
		link = {
			hello,
			device,
			send(header, body) {
				if (ws.readyState !== ws.OPEN) return;
				const bytes = body === undefined ? new Uint8Array(0) : body instanceof Uint8Array ? body : enc.encode(JSON.stringify(body));
				for (const p of encodeControlParts(header, bytes)) ws.send(p, { binary: true });
			},
			sendTerm(frame) {
				if (ws.readyState !== ws.OPEN) return;
				const out = new Uint8Array(frame.length + 1);
				out[0] = 0x01;
				out.set(frame, 1);
				ws.send(out, { binary: true });
			},
			close(code, reason) {
				shut(code, reason);
			},
			on(h) {
				handler = h;
			},
		};
		o.onLink3(link);
	}

	ws.on('message', (data, isBinary) => {
		if (ws.readyState !== ws.OPEN) return; // closing: what still comes is not read
		if (!isBinary) return refuse('a text message');
		let m: Transport;
		try {
			m = decodeTransport(toBytes(data));
		} catch (e) {
			return refuse(e instanceof WireError ? e.message : 'a message that does not decode');
		}
		if (!link) return first(m);
		if (m.kind === 'term') {
			const frame = new Uint8Array(5 + m.payload.length);
			new DataView(frame.buffer).setUint32(0, m.streamId >>> 0, true);
			frame[4] = m.termKind;
			frame.set(m.payload, 5);
			return handler?.term(frame);
		}
		if (m.kind === 'pipe') return refuse('the hc pipe is not served');
		if (m.flags & FLAG_DEFLATE) return refuse('deflate was not offered');
		let whole;
		try {
			whole = parts.add(m);
		} catch (e) {
			return refuse(e instanceof WireError ? e.message : 'parts out of order');
		}
		if (whole) handler?.control(whole.header, whole.body);
	});
}
