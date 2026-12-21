// What entered a conversation after a moment: a mark is taken when a prompt is sent, and asked later whether
// the prompt is among what came since, and whether a turn has ended since. A mark names places in the
// conversation, not times on the host's clock, so an agent on a machine whose clock is off answers the same.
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

/** The prompts and steers since the mark, each with a name that stays its own. */
export function saidSince(turns: readonly PluginTurn[], m: Mark): Array<{ key: string; text: string }> {
	const { base, newer } = after(turns, m);
	const steers = (t: PluginTurn, from: number) => steersOf(t).map((text, i) => ({ key: `${t.id}#${i}`, text })).slice(from);
	return [
		...(base ? steers(base, m.steers) : []),
		...newer.flatMap((t) => [...(t.prompt ? [{ key: t.id, text: t.prompt }] : []), ...steers(t, 0)]),
	];
}

/**
 * Whether a turn is known to have ended since the mark: it says how it ended, or another came after it. Not
 * every Claude turn writes that down, so the newest one has also ended when its agent has been at rest since
 * (`restingSince`, ms by the agent's own clock) a time after it began.
 */
export function endedSince(turns: readonly PluginTurn[], m: Mark, restingSince: number | null = null): boolean {
	const { base, newer } = after(turns, m);
	const last = turns.at(-1);
	const running = base && m.running ? [base] : [];
	return [...running, ...newer].some((t) => {
		if (t.outcome !== undefined || t !== last) return true;
		const began = t === base ? m.at : t.ts;
		return restingSince !== null && began !== undefined && restingSince > Date.parse(began);
	});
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
