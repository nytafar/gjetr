// What entered a conversation after a moment: a mark is taken when a prompt is sent, and asked later whether
// the prompt is among what came since, and whether the turn it landed in has ended. A mark names places in the
// conversation, not times on the host's clock, so an agent on a machine whose clock is a little off answers the same.
// Pure: the plugin's turns in, facts out.
import { createHash } from 'node:crypto';
import type { Turn as PluginTurn } from '@gjetr/plugin/turns';

/** Where a conversation stood. */
export interface Mark {
	/** The newest turn then; null when there was none. */
	turn: string | null;
	/** How many steers that turn had. */
	steers: number;
	/** It was still going. */
	running: boolean;
	/** The newest time in the conversation then, by the agent's own clock: for when `turn` can no longer be found. */
	at?: string;
}

/** A conversation nothing has been said in: everything in it comes after. */
export const EMPTY_MARK: Mark = { turn: null, steers: 0, running: false };

/** For a conversation not read yet: what came after `now`, as far as the two clocks agree. */
export const timeMark = (now: number): Mark => ({ turn: '', steers: 0, running: false, at: new Date(now).toISOString() });

const steersOf = (t: PluginTurn): string[] => t.entries.flatMap((e) => (e.kind === 'steer' ? [e.text] : []));

export function markOf(turns: readonly PluginTurn[], running: boolean): Mark {
	const last = turns.at(-1);
	if (!last) return EMPTY_MARK;
	const at = [last.ts, last.endTs, last.endedTs].filter((t): t is string => !!t).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
	return { turn: last.id, steers: steersOf(last).length, running, ...(at ? { at } : {}) };
}

/** The turns after the mark, and the turn it was taken in when that is still held. */
function after(turns: readonly PluginTurn[], m: Mark): { base: PluginTurn | null; newer: readonly PluginTurn[] } {
	if (m.turn === null) return { base: null, newer: turns };
	const i = turns.findIndex((t) => t.id === m.turn);
	if (i >= 0) return { base: turns[i]!, newer: turns.slice(i + 1) };
	// Another session in the same terminal (/clear), or a turn whose id a later read of the file gave anew.
	const at = m.at ? Date.parse(m.at) : NaN;
	return { base: null, newer: turns.filter((t) => t.ts !== undefined && Date.parse(t.ts) > at) };
}

/** A prompt handed over shows within this long, or within this long of the end of the turn it was sent into. */
export const SHOWS_WITHIN_MS = 10 * 60_000;

const ms = (iso: string | undefined): number => (iso === undefined ? NaN : Date.parse(iso));
const latest = (...times: number[]): number => Math.max(...times.filter((t) => Number.isFinite(t)));

/**
 * The prompts and steers since the mark that one handed over at `at` (ISO, the host's clock) may be, each with a
 * name that stays its own. What is said later than SHOWS_WITHIN_MS is somebody's later words.
 */
export function saidSince(turns: readonly PluginTurn[], m: Mark, at: string): Array<{ key: string; text: string }> {
	const { base, newer } = after(turns, m);
	const steers = (t: PluginTurn, from: number) => steersOf(t).map((text, i) => ({ key: `${t.id}#${i}`, text })).slice(from);
	// The conversation's own newest time counts too: the agent's clock may be ahead of the host's.
	const until = latest(ms(at), ms(m.at), ...(base && m.running ? [ms(base.endTs), ms(base.endedTs)] : [])) + SHOWS_WITHIN_MS;
	return [
		...(base ? steers(base, m.steers) : []),
		...newer.filter((t) => !(ms(t.ts) > until)).flatMap((t) => [...(t.prompt ? [{ key: t.id, text: t.prompt }] : []), ...steers(t, 0)]),
	];
}

/**
 * Whether the turn a prompt landed in, by its name there (`saidSince`), is known to have ended: it says how it
 * ended, or another came after it. Not every Claude turn writes that down, so the newest one has also ended when
 * its agent has been at rest since (`restingSince`, ms by the agent's own clock) a time after it began. `m`: the
 * mark the prompt was sent at.
 */
export function endedWith(turns: readonly PluginTurn[], landed: string, m: Mark | undefined, restingSince: number | null = null): boolean {
	const t = turns.find((x) => landed === x.id || landed.startsWith(`${x.id}#`));
	if (!t) return false;
	if (t.outcome !== undefined || t !== turns.at(-1)) return true;
	const began = latest(ms(t.ts), t.id === m?.turn ? ms(m.at) : NaN);
	return restingSince !== null && Number.isFinite(began) && restingSince > began;
}

/** When the newest turn that is not still going ended, if it says so: never an older one's end in its place. */
export function newestEnd(turns: readonly PluginTurn[], running: boolean): string | undefined {
	const last = turns.at(-1);
	return (running && last?.outcome === undefined ? turns.at(-2) : last)?.endedTs;
}

const flat = (s: string): string => s.replace(/\[Image #\d+\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const lines = (s: string): string => `\n${s.replace(/\[Image #\d+\]/g, '').split('\n').map((l) => flat(l)).filter(Boolean).join('\n')}\n`;
const KEPT_TEXT = 2000;
const sum = (s: string): string => createHash('sha256').update(s).digest('hex');

/** A prompt's words as they are remembered: the first of them, and the length and hash of them all, however long. */
export interface Kept {
	/** Its first characters. */
	text: string;
	/** All of it as it is compared (`flat`): how long, and its hash. */
	chars: number;
	sum: string;
}
export function kept(text: string): Kept {
	const all = flat(text);
	return { text: text.slice(0, KEPT_TEXT), chars: all.length, sum: sum(all) };
}

/**
 * Whether a prompt in the conversation is the one sent: the same words, or all of them as whole lines of it
 * (Claude joins the prompts that waited in its own queue). A word inside a sentence is not. Two long ones that
 * only begin alike are two.
 */
export function isPrompt(said: string, sent: Kept): boolean {
	const x = flat(said);
	if (!sent.chars || x.length < sent.chars) return false;
	if (x.length === sent.chars) return sum(x) === sent.sum;
	const head = flat(sent.text);
	if (head.length === sent.chars) return lines(said).includes(lines(sent.text));
	// Only its start is kept: what stands there in the joined prompt, at its whole length, must be it.
	for (let i = head ? x.indexOf(head) : -1; i >= 0; i = x.indexOf(head, i + 1)) if (sum(x.slice(i, i + sent.chars)) === sent.sum) return true;
	return false;
}
