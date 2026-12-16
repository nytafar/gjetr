import { describe, expect, it } from 'vitest';
import { buildSeed, CODE_OMITTED, SEED_MAX_CHARS, cutAtSentence, estimateTokens, foldLine, speakable, type LogEntry } from '../src/index.ts';

const at = '2026-12-12T10:00:00.000Z';

describe('foldLine', () => {
	it('tracks open delegations, unheard results and said', () => {
		const log: LogEntry[] = [
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'a', text: 'A' },
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'b', text: 'B' },
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'c', text: 'C' },
			{ at, lineId: 'cos', kind: 'result', delegationId: 'a', text: 'answer A', status: 'ok' },
			{ at, lineId: 'cos', kind: 'result', delegationId: 'b', text: 'answer B', status: 'question' },
			{ at, lineId: 'cos', kind: 'said', delegationId: 'a' },
		];
		const m = foldLine(log);
		expect(m.open).toEqual([{ delegationId: 'c', text: 'C' }]);
		expect(m.unheard).toEqual([{ delegationId: 'b', text: 'answer B', status: 'question' }]);
	});
});

describe('buildSeed', () => {
	const mem = {
		open: [{ delegationId: 'x', text: 'job' }],
		unheard: [],
		utterances: Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `line ${i}`, at })),
	};
	const limits = { maxItems: 128, maxTokens: 8192 };

	it('is one developer item that reads as background, with the newest lines of each kind', () => {
		expect(buildSeed(mem, limits)).toEqual([{
			role: 'developer',
			text: 'From the previous call (background, not new requests): "line 2" "line 4" "line 6" "line 8"\n'
				+ 'Already said: "line 5" "line 7" "line 9"\n'
				+ 'Still open: "job"',
		}]);
	});
	it('leaves out empty parts, and is empty when there is nothing', () => {
		expect(buildSeed({ open: [], unheard: [], utterances: [] }, limits)).toEqual([]);
		expect(buildSeed({ ...mem, utterances: [] }, limits)).toEqual([{ role: 'developer', text: 'Still open: "job"' }]);
	});
	it('shortens long lines and keeps the whole item small', () => {
		const long = 'word '.repeat(400).trim();
		const big = { open: Array.from({ length: 9 }, (_, i) => ({ delegationId: `o${i}`, text: `${i} ${long}` })), unheard: [], utterances: Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `${i} ${long}`, at })) };
		const [item] = buildSeed(big, limits);
		expect(item!.text.length).toBeLessThanOrEqual(SEED_MAX_CHARS);
		expect(item!.text).toMatch(/Still open: .*"8 word/);
		expect(item!.text).toContain('…"');
	});
	it('respects the provider token budget, dropping the oldest lines first', () => {
		const full = buildSeed(mem, limits)[0]!.text;
		const [item] = buildSeed(mem, { maxItems: 128, maxTokens: estimateTokens(full) - 3 });
		expect(item!.text).not.toContain('"line 2"');
		expect(item!.text).toContain('"line 8"');
		expect(buildSeed(mem, { maxItems: 0, maxTokens: 8192 })).toEqual([]);
	});
	it('counts utf8 bytes', () => {
		expect(estimateTokens('æøå')).toBe(2); // 6 bytes
	});
});

describe('speakable', () => {
	const o = { maxChars: 2000, maxChunkChars: 3200 };
	it('removes code fences and tables', () => {
		expect(speakable('See:\n| a | b |\n|---|---|\n| 1 | 2 |\nDone.', o)).toEqual([`See: ${CODE_OMITTED} Done.`]);
	});
	it('strips markdown and keeps inline code text', () => {
		expect(speakable('## Status\n- **Build** is `green`\n- [link](http://x)', o)).toEqual(['Status Build is green link']);
	});
	it('cuts at a sentence end', () => {
		expect(cutAtSentence('First sentence. Second sentence is long.', 25)).toBe('First sentence.');
	});
	it('splits long text into chunks', () => {
		const text = Array.from({ length: 20 }, (_, i) => `Setning nummer ${i}.`).join(' ');
		const chunks = speakable(text, { maxChars: 2000, maxChunkChars: 60 });
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.every((c) => c.length <= 60)).toBe(true);
		expect(chunks.join(' ')).toBe(text);
	});
	it('speaks only the part before a --- line', () => {
		expect(speakable('Done, three files changed.\n---\nsrc/a.ts\nsrc/b.ts', o)).toEqual(['Done, three files changed.']);
	});
	it('returns nothing for code only', () => {
		expect(speakable('```\nx\n```', o)).toEqual([CODE_OMITTED]);
	});
});
