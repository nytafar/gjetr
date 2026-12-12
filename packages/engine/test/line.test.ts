import { describe, expect, it } from 'vitest';
import { buildSeed, CODE_OMITTED, cutAtSentence, estimateTokens, foldLine, speakable, type LogEntry } from '../src/index.ts';

const at = '2026-12-12T10:00:00.000Z';

describe('foldLine', () => {
	it('tracks open delegations, unheard results and said', () => {
		const log: LogEntry[] = [
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'a', text: 'A' },
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'b', text: 'B' },
			{ at, lineId: 'cos', kind: 'delegation', delegationId: 'c', text: 'C' },
			{ at, lineId: 'cos', kind: 'result', delegationId: 'a', text: 'svar A', status: 'ok' },
			{ at, lineId: 'cos', kind: 'result', delegationId: 'b', text: 'svar B', status: 'question' },
			{ at, lineId: 'cos', kind: 'said', delegationId: 'a' },
		];
		const m = foldLine(log);
		expect(m.open).toEqual([{ delegationId: 'c', text: 'C' }]);
		expect(m.unheard).toEqual([{ delegationId: 'b', text: 'svar B', status: 'question' }]);
	});
});

describe('buildSeed', () => {
	const mem = {
		open: [{ delegationId: 'x', text: 'jobb' }],
		unheard: [],
		utterances: Array.from({ length: 10 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `linje ${i}`, at })),
	};
	it('puts open tasks first and keeps the newest lines within the item limit', () => {
		const seed = buildSeed(mem, { maxItems: 4, maxTokens: 10_000 });
		expect(seed.map((s) => s.text)).toEqual(['[OPPGAVE] jobb', 'linje 7', 'linje 8', 'linje 9']);
	});
	it('respects the token budget', () => {
		const seed = buildSeed(mem, { maxItems: 100, maxTokens: estimateTokens('[OPPGAVE] jobb') + 2 * estimateTokens('linje 9') });
		expect(seed.map((s) => s.text)).toEqual(['[OPPGAVE] jobb', 'linje 8', 'linje 9']);
	});
	it('counts utf8 bytes', () => {
		expect(estimateTokens('æøå')).toBe(2); // 6 bytes
	});
});

describe('speakable', () => {
	const o = { maxChars: 2000, maxChunkChars: 3200 };
	it('removes code fences and tables', () => {
		expect(speakable('Se:\n| a | b |\n|---|---|\n| 1 | 2 |\nFerdig.', o)).toEqual([`Se: ${CODE_OMITTED} Ferdig.`]);
	});
	it('strips markdown and keeps inline code text', () => {
		expect(speakable('## Status\n- **Bygg** er `grønt`\n- [lenke](http://x)', o)).toEqual(['Status Bygg er grønt lenke']);
	});
	it('cuts at a sentence end', () => {
		expect(cutAtSentence('Første setning. Andre setning er lang.', 25)).toBe('Første setning.');
	});
	it('splits long text into chunks', () => {
		const text = Array.from({ length: 20 }, (_, i) => `Setning nummer ${i}.`).join(' ');
		const chunks = speakable(text, { maxChars: 2000, maxChunkChars: 60 });
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.every((c) => c.length <= 60)).toBe(true);
		expect(chunks.join(' ')).toBe(text);
	});
	it('speaks only the part before a --- line', () => {
		expect(speakable('Ferdig, tre filer endret.\n---\nsrc/a.ts\nsrc/b.ts', o)).toEqual(['Ferdig, tre filer endret.']);
	});
	it('returns nothing for code only', () => {
		expect(speakable('```\nx\n```', o)).toEqual([CODE_OMITTED]);
	});
});
