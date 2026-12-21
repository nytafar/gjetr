// A protocol 3 client (design 11) on the standard WebSocket global (Node >= 22, browsers): the hello with
// the endpoint's token, the welcome, then control messages joined from their parts. Small on purpose: the
// host's CLI (`ask`, `status`, `pending`, `answer`) and the host's tests drive the host through it.
// Core: no host APIs.
import {
	bodyJson,
	decodeTransport,
	encodeJson,
	encodeTerm,
	Parts,
	SUBPROTOCOL_3,
	WelcomeBody,
	WireError,
	type Header,
	type PageRequest,
	type What,
} from '@gjetr/protocol/v3';
import { parseEndpoint } from './endpoint.ts';

type Welcome = import('zod').infer<typeof WelcomeBody>;

/** The subset of the WHATWG WebSocket this client uses. */
export interface WebSocket3Like {
	readonly readyState: number;
	binaryType?: string;
	send(data: Uint8Array): void;
	close(code?: number, reason?: string): void;
	onopen: ((ev: unknown) => void) | null;
	onmessage: ((ev: { data: unknown }) => void) | null;
	onclose: ((ev: { code: number; reason: string }) => void) | null;
	onerror: ((ev: unknown) => void) | null;
}
export type WebSocket3Ctor = new (url: string, protocols: string[]) => WebSocket3Like;

/** One control message from the host: its header and its body parsed (undefined when empty). */
export interface Got3 {
	header: Header;
	body: unknown;
}

/** A page request's answer: `code` set when it failed (the body is then `{message}`). */
export interface Rep3 {
	code?: string;
	body: unknown;
}

export interface Client3 {
	readonly welcome: Welcome;
	/** A message the shell sends (`line.send`, `term.attach`, ...): header `{t}`, the body v1's without `v` and `t`. */
	send(t: string, body?: unknown): void;
	/** A page request (`req`), answered by its `rep`; rejects when none comes in time or the link ends. */
	request(body: PageRequest | ({ t: string } & Record<string, unknown>), timeoutMs?: number): Promise<Rep3>;
	sub(sub: number, what: What, held?: { epoch: string; rev: number }): void;
	unsub(sub: number): void;
	/** Every control message after the welcome; returns a function that stops it. */
	on(h: (m: Got3) => void): () => void;
	/** Waits for the first message after now that `pred` takes. */
	next(pred: (m: Got3) => boolean, timeoutMs: number): Promise<Got3>;
	/** Terminal frames from the host: v1's layout `[streamId u32 LE][kind][payload]`. */
	onTerm(h: (streamId: number, kind: number, payload: Uint8Array) => void): () => void;
	sendTerm(streamId: number, kind: number, payload?: Uint8Array): void;
	/** Resolves when the socket has closed. */
	readonly closed: Promise<{ code: number; reason: string }>;
	close(reason?: string): void;
}

export interface Connect3Options {
	device: { kind: string; name: string };
	app: { name: string; version: string };
	caps: string[];
	/** What the client held (design 11, section 7). */
	subs?: Array<{ sub: number; what: What; epoch?: string; rev?: number }>;
	WebSocket?: WebSocket3Ctor;
	timeoutMs?: number;
	after?: (ms: number, fn: () => void) => () => void;
	/** As `on`, from the welcome on: what the host sends right behind it can be here before the caller has the client. */
	onMessage?: (m: Got3) => void;
}

const defaultAfter = (ms: number, fn: () => void) => {
	const t = setTimeout(fn, ms);
	return () => clearTimeout(t);
};

/** Opens a protocol 3 link to `ws://...#<token>` and resolves once the host has welcomed it. */
export function wsConnect3(endpoint: string, o: Connect3Options): Promise<Client3> {
	return new Promise<Client3>((resolve, reject) => {
		const { url, token } = parseEndpoint(endpoint);
		const Ctor = o.WebSocket ?? (globalThis as unknown as { WebSocket?: WebSocket3Ctor }).WebSocket;
		if (!Ctor) return reject(new Error('no WebSocket available'));
		const after = o.after ?? defaultAfter;
		const ws = new Ctor(url, [SUBPROTOCOL_3]);
		try {
			ws.binaryType = 'arraybuffer';
		} catch {
			/* not settable */
		}
		const parts = new Parts();
		const handlers = new Set<(m: Got3) => void>(o.onMessage ? [o.onMessage] : []);
		const termHandlers = new Set<(streamId: number, kind: number, payload: Uint8Array) => void>();
		const reps = new Map<string, { resolve(r: Rep3): void; reject(e: Error): void; cancel(): void }>();
		let welcomed = false;
		let refusal: string | null = null;
		let rid = 0;
		let closedWith: { code: number; reason: string } | null = null;
		let onClosed: (c: { code: number; reason: string }) => void = () => {};
		const closed = new Promise<{ code: number; reason: string }>((r) => (onClosed = r));

		const cancelConnect = after(o.timeoutMs ?? 10_000, () => fail(new Error('connect timeout')));
		function fail(e: Error): void {
			if (welcomed) return;
			welcomed = true; // settled
			cancelConnect();
			try {
				ws.close();
			} catch {
				/* closed */
			}
			reject(e);
		}
		const sendControl = (header: Header, body?: unknown) => {
			if (closedWith) return;
			for (const p of encodeJson(header, body)) ws.send(p);
		};

		const client: Client3 = {
			get welcome() {
				return welcome;
			},
			send: (t, body) => sendControl({ t }, body),
			request(body, timeoutMs = 30_000) {
				const id = `r${++rid}`;
				return new Promise<Rep3>((res, rej) => {
					if (closedWith) return rej(new Error(`the link closed: ${closedWith.code} ${closedWith.reason}`));
					const cancel = after(timeoutMs, () => {
						reps.delete(id);
						rej(new Error('no answer in time'));
					});
					reps.set(id, { resolve: res, reject: rej, cancel });
					sendControl({ t: 'req', rid: id }, body);
				});
			},
			sub: (sub, what, held) => sendControl({ t: 'sub', sub, ...(held ? { epoch: held.epoch, rev: held.rev } : {}) }, what),
			unsub: (sub) => sendControl({ t: 'unsub', sub }),
			on(h) {
				handlers.add(h);
				return () => void handlers.delete(h);
			},
			next(pred, timeoutMs) {
				return new Promise<Got3>((res, rej) => {
					const cancel = after(timeoutMs, () => {
						off();
						rej(new Error('no answer in time'));
					});
					const off = client.on((m) => {
						if (!pred(m)) return;
						off();
						cancel();
						res(m);
					});
				});
			},
			onTerm(h) {
				termHandlers.add(h);
				return () => void termHandlers.delete(h);
			},
			sendTerm: (streamId, kind, payload) => {
				if (!closedWith) ws.send(encodeTerm(streamId, kind, payload));
			},
			closed,
			close(reason = 'bye') {
				try {
					ws.close(1000, reason.slice(0, 100));
				} catch {
					/* closed */
				}
			},
		};
		let welcome!: Welcome;

		ws.onopen = () => {
			sendControl({ t: 'hello' }, { token, device: o.device, app: o.app, caps: o.caps, ...(o.subs ? { subs: o.subs } : {}) });
		};
		ws.onerror = () => fail(new Error('websocket error'));
		ws.onclose = (ev) => {
			closedWith = { code: ev.code, reason: ev.reason };
			fail(new Error(refusal ? `auth refused: ${refusal}` : `closed during connect: ${ev.code} ${ev.reason}`));
			for (const [, r] of reps) {
				r.cancel();
				r.reject(new Error(`the link closed: ${ev.code} ${ev.reason}`));
			}
			reps.clear();
			onClosed(closedWith);
		};
		ws.onmessage = (ev) => {
			if (!(ev.data instanceof ArrayBuffer)) return;
			let m;
			try {
				m = decodeTransport(new Uint8Array(ev.data));
			} catch (e) {
				return fail(new Error(e instanceof WireError ? e.message : 'a message that does not decode'));
			}
			if (m.kind === 'term') {
				for (const h of termHandlers) h(m.streamId, m.termKind, m.payload);
				return;
			}
			if (m.kind !== 'control') return;
			const whole = parts.add(m);
			if (!whole) return;
			const got: Got3 = { header: whole.header, body: whole.body.length ? bodyJson(whole.body) : undefined };
			if (!welcomed) {
				if (got.header.t === 'error') {
					refusal = String((got.body as { message?: unknown } | undefined)?.message ?? 'refused');
					return;
				}
				if (got.header.t !== 'welcome') return;
				const w = WelcomeBody.safeParse(got.body);
				if (!w.success) return fail(new Error('a welcome that does not parse'));
				welcome = w.data;
				welcomed = true;
				cancelConnect();
				return resolve(client);
			}
			if (got.header.t === 'rep' && typeof got.header.rid === 'string') {
				const r = reps.get(got.header.rid);
				if (r) {
					reps.delete(got.header.rid);
					r.cancel();
					r.resolve({ ...(got.header.code ? { code: got.header.code } : {}), body: got.body });
				}
			}
			if (got.header.t === 'ping') sendControl({ t: 'pong' }, got.body);
			for (const h of [...handlers]) h(got);
		};
	});
}
