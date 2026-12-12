// Binary terminal frames on the client WebSocket (design 04, 4.4): `[streamId u32 LE][kind u8][payload]`.
// One frame per WebSocket message, so there is no length field. Pure: Uint8Array only.
import { TermFrameKind } from './messages.ts';

export interface TermFrame {
	streamId: number;
	kind: number;
	payload: Uint8Array;
}

export const TERM_FRAME_HEADER = 5;

export function encodeTermFrame(streamId: number, kind: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
	const out = new Uint8Array(TERM_FRAME_HEADER + payload.length);
	const v = new DataView(out.buffer);
	v.setUint32(0, streamId >>> 0, true);
	v.setUint8(4, kind & 0xff);
	out.set(payload, TERM_FRAME_HEADER);
	return out;
}

/** Null when the frame is shorter than its header. The payload is a view into `bytes`. */
export function decodeTermFrame(bytes: Uint8Array): TermFrame | null {
	if (bytes.length < TERM_FRAME_HEADER) return null;
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return { streamId: v.getUint32(0, true), kind: v.getUint8(4), payload: bytes.subarray(TERM_FRAME_HEADER) };
}

/** CREDIT payload: u32 LE bytes the client has written into its emulator. */
export function creditPayload(bytes: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, Math.max(0, Math.min(bytes, 0xffffffff)) >>> 0, true);
	return out;
}

export function readCredit(payload: Uint8Array): number | null {
	return payload.length === 4 ? new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true) : null;
}

/** RESIZE payload: u16 LE cols, u16 LE rows. */
export function resizePayload(cols: number, rows: number): Uint8Array {
	const out = new Uint8Array(4);
	const v = new DataView(out.buffer);
	v.setUint16(0, Math.max(0, Math.min(cols, 0xffff)), true);
	v.setUint16(2, Math.max(0, Math.min(rows, 0xffff)), true);
	return out;
}

export function readResize(payload: Uint8Array): { cols: number; rows: number } | null {
	if (payload.length !== 4) return null;
	const v = new DataView(payload.buffer, payload.byteOffset, 4);
	return { cols: v.getUint16(0, true), rows: v.getUint16(2, true) };
}

export { TermFrameKind };
