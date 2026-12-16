// Protocol 3's transport messages (design 11, section 2): the plugin relay's protocol 2 framing with v1's
// terminal frame behind a type byte. One WebSocket binary message is one transport message; under Noise
// (step 3 of the plan) the same bytes are one Noise plaintext, so nothing here is larger than 65,519 bytes.
//
//   0x00 control:        [0x00][flags u8][hlen u16 LE][header JSON][body]
//   0x01 terminal frame: [0x01][streamId u32 LE][kind u8][payload]
//   0x11..0x1f hc pipe:  [0x10 + n][bytes]
//
// The header is short JSON with `t` and the routing fields; the body is opaque bytes (UTF-8 JSON for every
// message defined so far). A shell routes by the header and never has to parse a body it does not open.
// Pure: Uint8Array only.

export const T_CONTROL = 0x00;
export const T_TERM = 0x01;
export const T_PIPE_BASE = 0x10;
export const PIPE_MAX = 15;

/** The body is `deflate-raw` (capability `z.deflate-raw`). */
export const FLAG_DEFLATE = 0x01;
/** The body continues in the next control message with the same header and `part` one higher. */
export const FLAG_MORE = 0x02;

/** A Noise transport message's plaintext: 65,535 bytes less the 16-byte tag. */
export const MAX_MESSAGE = 65_519;
/** The most a header may take. */
export const MAX_HEADER = 1024;
/** The most body one part carries. */
export const MAX_BODY_PART = 60 * 1024;
/** The most DATA one terminal frame carries (v1 allowed 64 KiB, which does not fit a Noise message). */
export const MAX_TERM_DATA_V3 = 60 * 1024;

const CONTROL_PREFIX = 4;
const TERM_PREFIX = 6;

/** A control message's header: `t` names it; unknown fields are ignored. */
export type Header = { t: string; sub?: number; epoch?: string; rev?: number; rid?: string; part?: number; code?: string } & Record<string, unknown>;

export type Transport =
	| { kind: 'control'; flags: number; header: Header; body: Uint8Array }
	| { kind: 'term'; streamId: number; termKind: number; payload: Uint8Array }
	| { kind: 'pipe'; pipe: number; data: Uint8Array };

/** A transport message that is not protocol 3: the link ends with 4400. */
export class WireError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'WireError';
	}
}

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const EMPTY = new Uint8Array(0);

export function encodeControl(header: Header, body: Uint8Array = EMPTY, flags = 0): Uint8Array {
	const head = encoder.encode(JSON.stringify(header));
	if (head.length > MAX_HEADER) throw new WireError(`a ${header.t} header of ${head.length} bytes`);
	if (CONTROL_PREFIX + head.length + body.length > MAX_MESSAGE) {
		throw new WireError(`a ${header.t} message of ${head.length + body.length} bytes does not fit one transport message`);
	}
	const out = new Uint8Array(CONTROL_PREFIX + head.length + body.length);
	out[0] = T_CONTROL;
	out[1] = flags & 0xff;
	out[2] = head.length & 0xff;
	out[3] = head.length >> 8;
	out.set(head, CONTROL_PREFIX);
	out.set(body, CONTROL_PREFIX + head.length);
	return out;
}

/**
 * A control message whose body may be longer than one part: cut into parts of at most `chunk` bytes, each
 * with the whole header and `part` counting from 0 (left out on a body that fits one message), every part
 * but the last flagged {@link FLAG_MORE}. `flags` (deflate, applied to the whole body first) is on every part.
 */
export function encodeControlParts(header: Header, body: Uint8Array, flags = 0, chunk = MAX_BODY_PART): Uint8Array[] {
	const size = Math.max(1, Math.min(chunk, MAX_BODY_PART));
	if (body.length <= size) return [encodeControl(header, body, flags)];
	const parts: Uint8Array[] = [];
	for (let at = 0, part = 0; at < body.length; at += size, part++) {
		const last = at + size >= body.length;
		parts.push(encodeControl({ ...header, part }, body.subarray(at, Math.min(at + size, body.length)), last ? flags : flags | FLAG_MORE));
	}
	return parts;
}

/** A control message with a JSON body (or none), cut into parts when it is long. */
export function encodeJson(header: Header, body?: unknown): Uint8Array[] {
	return encodeControlParts(header, body === undefined ? EMPTY : encoder.encode(JSON.stringify(body)));
}

export function encodeTerm(streamId: number, termKind: number, payload: Uint8Array = EMPTY): Uint8Array {
	if (payload.length > MAX_TERM_DATA_V3) throw new WireError(`a terminal frame of ${payload.length} bytes`);
	const out = new Uint8Array(TERM_PREFIX + payload.length);
	const v = new DataView(out.buffer);
	out[0] = T_TERM;
	v.setUint32(1, streamId >>> 0, true);
	out[5] = termKind & 0xff;
	out.set(payload, TERM_PREFIX);
	return out;
}

export function encodePipe(pipe: number, data: Uint8Array): Uint8Array {
	if (!Number.isInteger(pipe) || pipe < 1 || pipe > PIPE_MAX) throw new WireError(`there is no pipe ${pipe}`);
	if (data.length === 0 || data.length + 1 > MAX_MESSAGE) throw new WireError(`${data.length} bytes of a pipe do not fit one message`);
	const out = new Uint8Array(1 + data.length);
	out[0] = T_PIPE_BASE + pipe;
	out.set(data, 1);
	return out;
}

/** Reads one transport message; throws {@link WireError} on anything that is not protocol 3. */
export function decodeTransport(bytes: Uint8Array): Transport {
	if (bytes.length === 0) throw new WireError('an empty message');
	if (bytes.length > MAX_MESSAGE) throw new WireError(`a message of ${bytes.length} bytes`);
	const type = bytes[0] as number;
	if (type === T_TERM) {
		if (bytes.length < TERM_PREFIX) throw new WireError('a terminal frame cut short');
		const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		return { kind: 'term', streamId: v.getUint32(1, true), termKind: bytes[5] as number, payload: bytes.subarray(TERM_PREFIX) };
	}
	if (type > T_PIPE_BASE && type <= T_PIPE_BASE + PIPE_MAX) {
		if (bytes.length === 1) throw new WireError('a pipe message without data');
		return { kind: 'pipe', pipe: type - T_PIPE_BASE, data: bytes.subarray(1) };
	}
	if (type !== T_CONTROL) throw new WireError(`an unknown message type 0x${type.toString(16)}`);
	if (bytes.length < CONTROL_PREFIX) throw new WireError('a control message cut short');
	const flags = bytes[1] as number;
	const hlen = (bytes[2] as number) | ((bytes[3] as number) << 8);
	if (hlen > MAX_HEADER) throw new WireError(`a header of ${hlen} bytes`);
	if (CONTROL_PREFIX + hlen > bytes.length) throw new WireError('a header longer than its message');
	let header: unknown;
	try {
		header = JSON.parse(decoder.decode(bytes.subarray(CONTROL_PREFIX, CONTROL_PREFIX + hlen)));
	} catch {
		throw new WireError('a header that is not JSON');
	}
	if (typeof header !== 'object' || header === null || Array.isArray(header)) throw new WireError('a header that is not a JSON object');
	const h = header as Record<string, unknown>;
	if (typeof h.t !== 'string' || h.t.length === 0) throw new WireError('a control message without a name');
	return { kind: 'control', flags, header: h as Header, body: bytes.subarray(CONTROL_PREFIX + hlen) };
}

/**
 * Puts parts back together. Parts of one body come in order, but parts of different bodies may be
 * interleaved; a body is known by its header without `part`. `add` gives the whole message once its last
 * part is in, or null while it waits for more.
 */
export class Parts {
	readonly #open = new Map<string, { next: number; chunks: Uint8Array[]; bytes: number }>();

	readonly #maxBody: number;

	constructor(maxBody = 48 * 1024 * 1024) {
		this.#maxBody = maxBody;
	}

	add(m: Extract<Transport, { kind: 'control' }>): Extract<Transport, { kind: 'control' }> | null {
		const more = (m.flags & FLAG_MORE) !== 0;
		if (m.header.part === undefined && !more) return m;
		const { part, ...rest } = m.header;
		const key = JSON.stringify(rest);
		const n = typeof part === 'number' ? part : 0;
		let open = this.#open.get(key);
		if (n === 0) {
			open = { next: 0, chunks: [], bytes: 0 };
			this.#open.set(key, open);
		}
		if (!open || open.next !== n) {
			this.#open.delete(key);
			throw new WireError(`part ${n} of ${m.header.t} out of order`);
		}
		open.next++;
		open.chunks.push(m.body);
		open.bytes += m.body.length;
		if (open.bytes > this.#maxBody) {
			this.#open.delete(key);
			throw new WireError(`a ${m.header.t} body over ${this.#maxBody} bytes`);
		}
		if (more) return null;
		this.#open.delete(key);
		const body = new Uint8Array(open.bytes);
		let at = 0;
		for (const c of open.chunks) {
			body.set(c, at);
			at += c.length;
		}
		return { kind: 'control', flags: m.flags & ~FLAG_MORE, header: rest as Header, body };
	}
}

export function bodyJson(body: Uint8Array): unknown {
	if (body.length === 0) return undefined;
	try {
		return JSON.parse(decoder.decode(body));
	} catch {
		throw new WireError('a body that is not JSON');
	}
}
