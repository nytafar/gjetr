// herdr-core's framed wire format (herdr-core schema/README.md, "Framed mode"):
// `[channel u32 LE][kind u8][len u32 LE][payload]`, payload at most 16 MiB. Before framing starts,
// the stream is plain JSON lines (the `hello` reply is the last one). Pure: Uint8Array only.

export const HcFrameKind = {
	Data: 0,
	Credit: 1,
	Close: 2,
	Resize: 3,
	Focus: 4,
	Facts: 5,
	AutomaticInput: 6,
} as const;

export const HC_FRAME_HEADER = 9;
export const HC_MAX_PAYLOAD = 16 * 1024 * 1024;
const MAX_PLAIN_LINE = 1024 * 1024;
const EMPTY = new Uint8Array(0);

export interface HcFrame {
	channel: number;
	kind: number;
	payload: Uint8Array;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
export const utf8 = (s: string): Uint8Array => encoder.encode(s);
export const text = (b: Uint8Array): string => decoder.decode(b);

export function encodeHcFrame(channel: number, kind: number, payload: Uint8Array | string = EMPTY): Uint8Array {
	const body = typeof payload === 'string' ? utf8(payload) : payload;
	if (body.length > HC_MAX_PAYLOAD) throw new RangeError(`frame payload of ${body.length} bytes`);
	const out = new Uint8Array(HC_FRAME_HEADER + body.length);
	const v = new DataView(out.buffer);
	v.setUint32(0, channel >>> 0, true);
	v.setUint8(4, kind & 0xff);
	v.setUint32(5, body.length, true);
	out.set(body, HC_FRAME_HEADER);
	return out;
}

export function u32(n: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, Math.max(0, Math.min(n, 0xffffffff)) >>> 0, true);
	return out;
}

export function readU32(payload: Uint8Array): number | null {
	return payload.length === 4 ? new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true) : null;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
	if (a.length === 0) return b;
	const out = new Uint8Array(a.length + b.length);
	out.set(a, 0);
	out.set(b, a.length);
	return out;
}

export interface DecoderSink {
	/** A plain line before framing. The sink may call `startFrames()` from here. */
	line(text: string): void;
	frame(frame: HcFrame): void;
	error(error: Error): void;
}

/**
 * Splits a byte stream into plain lines, then frames. The switch is the sink's: it calls
 * `startFrames()` from the `line` that carried the framed `hello` reply, and the rest of that same
 * chunk is already read as frames. Chunks may split frames anywhere.
 */
export class HcFrameDecoder {
	#buf: Uint8Array = EMPTY;
	#parked: Uint8Array[] = [];
	#parkedBytes = 0;
	#need = 0;
	#framed = false;
	#failed = false;
	readonly #sink: DecoderSink;

	constructor(sink: DecoderSink) {
		this.#sink = sink;
	}

	get framed(): boolean {
		return this.#framed;
	}

	startFrames(): void {
		this.#framed = true;
	}

	push(chunk: Uint8Array): void {
		if (this.#failed || chunk.length === 0) return;
		// A big frame arrives in many chunks: join them once, not on every chunk.
		if (this.#need > 0 && this.#buf.length + this.#parkedBytes + chunk.length < this.#need) {
			this.#parked.push(chunk);
			this.#parkedBytes += chunk.length;
			return;
		}
		if (this.#parked.length > 0) {
			const all = new Uint8Array(this.#buf.length + this.#parkedBytes + chunk.length);
			let at = 0;
			for (const p of [this.#buf, ...this.#parked, chunk]) {
				all.set(p, at);
				at += p.length;
			}
			this.#buf = all;
			this.#parked = [];
			this.#parkedBytes = 0;
		} else this.#buf = concat(this.#buf, chunk);
		this.#need = 0;
		let off = 0;
		for (;;) {
			if (!this.#framed) {
				const nl = this.#buf.indexOf(0x0a, off);
				if (nl < 0) {
					if (this.#buf.length - off > MAX_PLAIN_LINE) return this.#fail(new Error('herdr-core sent an oversized line before framing'));
					break;
				}
				let line = text(this.#buf.subarray(off, nl));
				if (line.endsWith('\r')) line = line.slice(0, -1);
				off = nl + 1;
				if (line.trim()) this.#sink.line(line);
				if (this.#failed) return;
				continue;
			}
			if (this.#buf.length - off < HC_FRAME_HEADER) {
				this.#need = HC_FRAME_HEADER;
				break;
			}
			const v = new DataView(this.#buf.buffer, this.#buf.byteOffset + off, HC_FRAME_HEADER);
			const channel = v.getUint32(0, true);
			const kind = v.getUint8(4);
			const len = v.getUint32(5, true);
			if (len > HC_MAX_PAYLOAD) return this.#fail(new Error(`herdr-core sent a frame of ${len} bytes`));
			const end = off + HC_FRAME_HEADER + len;
			if (this.#buf.length < end) {
				this.#need = HC_FRAME_HEADER + len;
				break;
			}
			const payload = this.#buf.slice(off + HC_FRAME_HEADER, end);
			off = end;
			this.#sink.frame({ channel, kind, payload });
			if (this.#failed) return;
		}
		this.#buf = off >= this.#buf.length ? EMPTY : this.#buf.subarray(off);
		if (this.#need > 0) this.#need = Math.max(0, this.#need); // bytes the head frame needs in total
	}

	#fail(e: Error): void {
		this.#failed = true;
		this.#buf = EMPTY;
		this.#parked = [];
		this.#sink.error(e);
	}
}

/** Splits event-channel DATA into JSON lines; a line may span frames. */
export class LineSplitter {
	#rest = '';
	readonly #decoder = new TextDecoder();

	push(chunk: Uint8Array): string[] {
		const s = this.#rest + this.#decoder.decode(chunk, { stream: true });
		const parts = s.split('\n');
		this.#rest = parts.pop() ?? '';
		return parts.filter((l) => l.trim().length > 0);
	}
}
