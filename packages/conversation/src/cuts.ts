// Wire cuts (design 05, 4.7). Caps, not targets. Lengths of text are in UTF-16 code units (what
// `omitted` counts); byte caps are UTF-8 bytes. Never cut inside a surrogate pair.
import type { Cut } from './model.ts';

export interface WireLimits {
	/** What the agent and the user said, and a plan: whole, whatever else a turn holds. Only a guard against a file pasted in as a prompt. */
	words: number;
	/** Other text: thinking, a call's strings, a row's prompt (P6). */
	text: number;
	/** ToolCall.output tail, bytes. */
	output: number;
	/** ToolCall.raw head, bytes. */
	raw: number;
	/** diff.unified and shell, bytes. */
	diff: number;
	calls: number;
	/** One whole turn, bytes of JSON. */
	turn: number;
	/** A snapshot's turns, bytes of JSON. */
	snapshot: number;
	/** Any frame (MAX_MESSAGE_BYTES). */
	frame: number;
}

export const WIRE_LIMITS: WireLimits = {
	words: 1_000_000,
	text: 32_000,
	output: 2048,
	raw: 2048,
	diff: 32 * 1024,
	calls: 200,
	turn: 96 * 1024,
	snapshot: 192 * 1024,
	frame: 256 * 1024,
};

const enc = new TextEncoder();
export const utf8Length = (s: string): number => enc.encode(s).length;

function safeEnd(s: string, end: number): number {
	if (end <= 0) return 0;
	if (end >= s.length) return s.length;
	const c = s.charCodeAt(end - 1);
	return c >= 0xd800 && c <= 0xdbff ? end - 1 : end;
}

function safeStart(s: string, start: number): number {
	if (start <= 0) return 0;
	const c = s.charCodeAt(start);
	return c >= 0xdc00 && c <= 0xdfff ? start + 1 : start;
}

/** Cuts at a line break before `max` (else at `max`), never inside a surrogate pair. */
export function cutText(s: string, max: number): { text: string; cut?: Cut } {
	if (s.length <= max) return { text: s };
	let end = s.lastIndexOf('\n', max);
	if (end < max / 2) end = max;
	end = safeEnd(s, end);
	return { text: s.slice(0, end), cut: { omitted: s.length - end } };
}

/** The first `maxBytes` UTF-8 bytes, cut at a code point. */
export function headBytes(s: string, maxBytes: number): { text: string; cut?: Cut } {
	if (utf8Length(s) <= maxBytes) return { text: s };
	let lo = 0;
	let hi = Math.min(s.length, maxBytes);
	while (lo < hi) {
		const mid = Math.ceil((lo + hi) / 2);
		if (utf8Length(s.slice(0, safeEnd(s, mid))) <= maxBytes) lo = mid;
		else hi = mid - 1;
	}
	const end = safeEnd(s, lo);
	return { text: s.slice(0, end), cut: { omitted: s.length - end } };
}

/** The last `maxBytes` UTF-8 bytes, from a line start when one is near (the tail of an output). */
export function tailBytes(s: string, maxBytes: number): { text: string; cut?: Cut } {
	if (utf8Length(s) <= maxBytes) return { text: s };
	let lo = Math.max(0, s.length - maxBytes);
	while (lo < s.length && utf8Length(s.slice(safeStart(s, lo))) > maxBytes) lo++;
	let start = safeStart(s, lo);
	const nl = s.indexOf('\n', start);
	if (nl >= 0 && nl < start + maxBytes / 4 && nl + 1 < s.length) start = nl + 1;
	return { text: s.slice(start), cut: { omitted: start } };
}

/** One line, at most `max` characters. */
export function firstLine(s: string, max: number): string {
	const line = s.trimStart().split('\n', 1)[0] ?? '';
	return line.length <= max ? line : line.slice(0, safeEnd(line, max - 1)) + '…';
}
