// The plugin's turns as protocol 3 carries them (design 11, section 4.2; ADR-0009): each entry with a key
// that stays while the turn grows, and the turn's number and whether it is still going. What the user and the
// agent said goes whole; what the tools took and gave is cut, with the cut's path, and harder in a big turn. Pure.
//
// What is not here: the call a request waits on (the page reads it off `pending`), and calls grouped into
// runs (the page's drawing).
import { cutText, headBytes, WIRE_LIMITS } from '@gjetr/conversation';
import type { Turn as PluginTurn, TurnEntry } from '@gjetr/plugin/turns';
import type { Cut3, Entry3, Turn3 } from '@gjetr/protocol/v3';

/** What one turn may hold before its calls and thinking are cut harder (bytes of JSON). */
export const TURN_SOFT_BYTES = 384 * 1024;
/** What one turn may hold before its oldest calls and thoughts go (bytes of JSON). */
export const TURN_HARD_BYTES = 1024 * 1024;
/** The entries a turn carries: past it, its oldest calls and thoughts go; their count is the turn's cut at `entries`. */
export const MAX_ENTRIES = 400;
/** A value of a call's input that is not a string, past this as JSON, goes as its JSON cut. */
const INPUT_VALUE_BYTES = 8 * 1024;
const HARD = { text: 2000, bytes: 2048 };

type Limits = { text: number; bytes: number };
const NORMAL: Limits = { text: WIRE_LIMITS.text, bytes: WIRE_LIMITS.diff };
const TIGHT: Limits = { text: HARD.text, bytes: HARD.bytes };

/** Claude's plan, which the page shows as its answer. */
const isPlan = (e: { kind: string; name?: unknown }): boolean => e.kind === 'tool' && typeof e.name === 'string' && e.name.trim().toLowerCase() === 'exitplanmode';
/** What a turn may go without when it holds too much: the work, never what was said. */
const isWork = (e: { kind: string; name?: unknown }): boolean => e.kind === 'thinking' || e.kind === 'shell' || (e.kind === 'tool' && !isPlan(e));

/** `entries` without their `n` oldest that are work. */
function withoutOldestWork<T extends { kind: string }>(entries: T[], n: number): T[] {
	let left = n;
	return entries.filter((e) => left <= 0 || !isWork(e) || left-- <= 0);
}

class Cutter {
	readonly cuts: Cut3[] = [];
	text(s: string, max: number, path: Array<string | number>): string {
		const c = cutText(s, max);
		if (c.cut) this.cuts.push({ path, omitted: c.cut.omitted });
		return c.text;
	}
	bytes(s: string, max: number, path: Array<string | number>): string {
		const c = headBytes(s, max);
		if (c.cut) this.cuts.push({ path, omitted: s.length - c.text.length });
		return c.text;
	}
}

/** An entry's own id where it has one; else its kind and place among the turn's entries. */
function baseKey(e: TurnEntry, i: number): string {
	switch (e.kind) {
		case 'text':
			return `x:${e.messageId}`;
		case 'thinking':
			return `th:${e.messageId}`;
		case 'tool':
			return `c:${e.id}`;
		case 'image':
			return `i:${e.id}`;
		case 'resume':
			return `r:${e.id}`;
		default:
			return `${e.kind}:${i}`;
	}
}

function entry3(e: TurnEntry, key: string, l: Limits): Entry3 {
	const c = new Cutter();
	let out: Record<string, unknown>;
	switch (e.kind) {
		case 'text':
		case 'steer':
			out = { ...e, text: c.text(e.text, WIRE_LIMITS.words, ['text']) };
			break;
		case 'thinking':
			out = { ...e, text: c.text(e.text, l.text, ['text']) };
			break;
		case 'tool': {
			const input: Record<string, unknown> = {};
			for (const [k, v] of Object.entries(e.input)) {
				if (typeof v === 'string') input[k] = c.text(v, isPlan(e) ? WIRE_LIMITS.words : l.text, ['input', k]);
				else {
					const json = JSON.stringify(v) ?? '';
					input[k] = json.length > INPUT_VALUE_BYTES ? c.text(json, INPUT_VALUE_BYTES, ['input', k]) : v;
				}
			}
			out = {
				...e,
				input,
				result: e.result === null ? null : c.bytes(e.result, l.bytes, ['result']),
				report: e.report === null ? null : c.text(e.report, WIRE_LIMITS.words, ['report']),
			};
			const latest = e.subagent?.latest;
			if (latest) {
				const { subagent: _s, ...step } = latest as typeof latest & { subagent?: unknown };
				const small =
					step.kind === 'tool'
						? { ...step, result: step.result === null ? null : c.bytes(step.result, HARD.bytes, ['subagent', 'latest', 'result']), report: null }
						: { ...step, text: c.text(step.text, HARD.text, ['subagent', 'latest', 'text']) };
				out.subagent = { ...e.subagent, latest: small };
			}
			break;
		}
		case 'compaction':
			out = { ...e, summary: c.text(e.summary, l.text, ['summary']) };
			break;
		case 'notice':
		case 'resume':
			out = { ...e, text: c.text(e.text, l.text, ['text']) };
			break;
		case 'shell':
			out = { ...e, stdout: e.stdout === null ? null : c.bytes(e.stdout, l.bytes, ['stdout']), stderr: c.bytes(e.stderr, l.bytes, ['stderr']) };
			break;
		default:
			out = { ...(e as object) };
	}
	return { ...out, key, ...(c.cuts.length ? { cuts: c.cuts } : {}) } as Entry3;
}

export interface Turn3Options {
	/** Its number from the first turn the host knows. */
	n: number;
	live: boolean;
	/** Images the prompt came with, where the turn model keeps only the words (Codex). */
	promptImages?: number;
}

export function turn3(t: PluginTurn, o: Turn3Options, limits: Limits = NORMAL): Turn3 {
	const seen = new Map<string, number>();
	const all = t.entries.map((e, i) => {
		let key = baseKey(e, i);
		const n = seen.get(key) ?? 0;
		seen.set(key, n + 1);
		if (n) key = `${key}#${n}`;
		return entry3(e, key, limits);
	});
	const c = new Cutter();
	// Keys are made over every entry first, so an entry keeps its key when older ones stop being carried.
	let entries = withoutOldestWork(all, all.length - MAX_ENTRIES);
	const { entries: _e, prompt, diff, ...head } = t;
	const failed = t.entries.filter((e) => e.kind === 'tool' && e.status === 'error').length;
	const out: Turn3 = {
		...head,
		n: o.n,
		live: o.live,
		prompt: c.text(prompt, WIRE_LIMITS.words, ['prompt']),
		...(diff !== undefined ? { diff: c.bytes(diff, limits.bytes, ['diff']) } : {}),
		...(o.promptImages ? { promptImages: o.promptImages } : {}),
		...(failed ? { failedCalls: failed } : {}),
		...(c.cuts.length ? { cuts: c.cuts } : {}),
		entries,
	};
	if (limits === NORMAL && JSON.stringify(out).length > TURN_SOFT_BYTES) return turn3(t, o, TIGHT);
	// Cut hard and still too big: the oldest work goes, a quarter at a time.
	for (let work = entries.filter(isWork).length; work > 0 && JSON.stringify(out).length > TURN_HARD_BYTES; work = entries.filter(isWork).length) {
		entries = withoutOldestWork(entries, Math.ceil(work / 4));
		out.entries = entries;
	}
	const dropped = all.length - entries.length;
	if (dropped > 0) out.cuts = [...(out.cuts ?? []), { path: ['entries'], omitted: dropped }];
	return out;
}

export interface Turns3Options {
	agent: 'claude-code' | 'codex';
	/** Turns before the first held one, counted (0 when none or unknown). */
	before: number;
	/** The runtime's word on the newest turn: working (true), not (false), unknown (trust the source). */
	working?: boolean;
	promptImages?: (turnId: string) => number | undefined;
}

/** The turns of a session as protocol 3 carries them, numbered from the first the host knows. */
export function turns3(turns: readonly PluginTurn[], o: Turns3Options): Turn3[] {
	const last = turns.length - 1;
	return turns.map((t, i) => {
		const newest = i === last;
		// A Codex turn is live until it ends; a Claude turn only while newest, and the
		// newest only while the runtime does not say it stopped.
		const live = !t.outcome && (o.agent === 'codex' || newest) && (newest ? (o.working ?? true) : true);
		const images = o.promptImages?.(t.id);
		return turn3(t, { n: o.before + i + 1, live, ...(images ? { promptImages: images } : {}) });
	});
}
