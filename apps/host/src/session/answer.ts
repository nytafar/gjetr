// What a turn answered: the Markdown read aloud for a Codex session, and the one line a done notification
// carries, for either agent. Pure: the plugin's turn in, words out.
import { cutText, firstLine, utf8Length, WIRE_LIMITS } from '@gjetr/conversation';
import type { TextEntry, Turn as PluginTurn } from '@gjetr/plugin/turns';

/** Its last final text, or its last text. */
function answerOf(turn: PluginTurn | undefined): TextEntry | undefined {
	const texts = (turn?.entries ?? []).filter((e): e is TextEntry => e.kind === 'text' && e.text.trim() !== '');
	return texts.findLast((e) => e.phase === 'final') ?? texts.at(-1);
}

/**
 * Codex's answer of a turn: its last final text, or its last text, as the wire carries it (cut at the wire's
 * text limit). Codex says which text is final, and the plugin's rule (every text after the last tool call)
 * would add commentary written after the last call; which is right is not settled, so Codex keeps this rule.
 */
export function lastFinalText(turn: PluginTurn | undefined): string | null {
	const answer = answerOf(turn);
	return answer ? cutText(answer.text, WIRE_LIMITS.text).text.trim() || null : null;
}

/** A turn's answer in one line, for a notification: the first line of `lastFinalText` that has words, without Markdown. */
export function answerLine(turn: PluginTurn | undefined): string | null {
	const answer = answerOf(turn);
	if (!turn || !answer) return null;
	const words = cutText(answer.text, isLong(turn, answer) ? LONG_TURN_REACH : WIRE_LIMITS.text).text
		.split('\n')
		.map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '').trim())
		.filter((l) => l && !/^(```|---|\|)/.test(l))
		.join('\n')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_`~]+/g, '');
	return firstLine(words, 400).trim() || null;
}

/**
 * In a very long turn (LONG_TURN bytes) the line is looked for in the answer's first LONG_TURN_REACH characters
 * only. An odd rule: it gives a shorter line, and none when the answer opens on a table. It is kept because a
 * change to a done notification's words is the owner's to make; without `isLong` every line is up to 400.
 */
const LONG_TURN = 96 * 1024;
const LONG_TURN_REACH = 200;
/** The fields of a call's input that say what it is about. */
const ABOUT = ['file_path', 'pattern', 'command', 'query', 'description', 'url'];

/** A turn's length is what it says beside its answer and its calls' results: each call as one line, each other text by its start. */
function isLong(turn: PluginTurn, answer: TextEntry): boolean {
	const size = utf8Length(JSON.stringify([turn.prompt, turn.diff, turn.entries.map((e) => {
		if (e.kind === 'text') return e === answer ? e : { ...e, text: e.text.slice(0, LONG_TURN_REACH) };
		if (e.kind !== 'tool') return e;
		const about = ABOUT.map((k) => e.input[k]).find((v) => typeof v === 'string' && v);
		return { ...e, input: firstLine(String(about ?? ''), 300), result: e.row?.kind === 'item' ? e.result : null, startTs: undefined, endTs: undefined };
	})]));
	return size > LONG_TURN;
}
