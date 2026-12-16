// Shapes an answer for speech: code and tables out, cut at a sentence end, split into chunks.
// Pattern from LiveBridge Text/AnswerShaper.swift:8-110 (MIT) and Talkative src/voice/speakable.ts (MIT).

export const CODE_OMITTED = '(code left out, see the session)';

/** Returns the chunks to speak, in order. Empty if nothing speakable remains. */
export function speakable(text: string, opts: { maxChars: number; maxChunkChars: number }): string[] {
	// only the part before a `---` line is spoken; the rest is for screens
	let t = text.replace(/\r\n/g, '\n').split(/^\s*---\s*$/m)[0] ?? '';
	// fenced code blocks
	t = t.replace(/```[\s\S]*?(```|$)/g, `\n${CODE_OMITTED}\n`);
	// markdown tables: runs of lines starting with |
	t = t.replace(/(^\s*\|.*\|\s*$\n?)+/gm, `${CODE_OMITTED}\n`);
	// inline code: keep the text, drop backticks
	t = t.replace(/`([^`]*)`/g, '$1');
	// headings, emphasis, list bullets, links
	t = t.replace(/^#{1,6}\s+/gm, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1');
	t = t.replace(/^\s*[-*+]\s+/gm, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
	// collapse repeated omission notes and whitespace
	t = t.replace(new RegExp(`(${escape(CODE_OMITTED)}\\s*)+`, 'g'), `${CODE_OMITTED} `);
	t = t.replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
	if (!t) return [];
	t = cutAtSentence(t, opts.maxChars);
	return chunk(t, opts.maxChunkChars);
}

function escape(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Cuts to at most max chars, at the last sentence end if there is one in the second half. */
export function cutAtSentence(t: string, max: number): string {
	if (t.length <= max) return t;
	const head = t.slice(0, max);
	const end = Math.max(head.lastIndexOf('. '), head.lastIndexOf('! '), head.lastIndexOf('? '), head.lastIndexOf('.'));
	if (end >= max / 2) return head.slice(0, end + 1).trim();
	const space = head.lastIndexOf(' ');
	return (space > 0 ? head.slice(0, space) : head).trim() + ' …';
}

function chunk(t: string, max: number): string[] {
	const out: string[] = [];
	let rest = t;
	while (rest.length > max) {
		const piece = cutAtSentence(rest, max).replace(/ …$/, '');
		out.push(piece);
		rest = rest.slice(piece.length).trim();
	}
	if (rest) out.push(rest);
	return out;
}
