// The wire layer's contract (design 05, 4): diffTurn/applyTurnPatch, and the cuts. What a source becomes is the
// host's (apps/host/test/conversation.test.ts): the plugin's reducers read it.
import { describe, expect, it } from 'vitest';
import { cutText, firstLine, headBytes, tailBytes, utf8Length } from '../src/cuts.ts';
import type { Turn } from '../src/model.ts';
import { applyTurnPatch, diffTurn } from '../src/patch.ts';

describe('patches', () => {
	const turn = (items: Turn['items'], extra: Partial<Turn> = {}): Turn => ({ id: 't', n: 1, prompt: { text: 'p' }, items, live: true, ...extra });
	const text = (key: string, md: string) => ({ key, t: 'text' as const, md });
	it('diffs and applies: set, drop, order, head; full for new or mostly changed turns', () => {
		const keep = ['f', 'g', 'h', 'i'].map((k) => text(k, k));
		const a = turn([text('a', '1'), text('b', '2'), text('c', '3'), text('d', '4'), ...keep]);
		const b = turn([text('a', '1'), text('c', '3!'), text('d', '4'), ...keep, text('e', '5')], { live: false, outcome: 'completed' });
		const p = diffTurn(a, b)!;
		expect(p).toEqual({ id: 't', head: { live: false, outcome: 'completed' }, set: [text('c', '3!'), text('e', '5')], drop: ['b'], order: ['a', 'c', 'd', 'f', 'g', 'h', 'i', 'e'] });
		expect(applyTurnPatch(a, p)).toEqual(b);
		expect(diffTurn(a, a)).toBeNull();
		expect(diffTurn(undefined, a)).toEqual({ full: a });
		expect('full' in diffTurn(a, turn([text('x', '1'), text('y', '2'), text('z', '3')]))!).toBe(true);
		expect('full' in diffTurn(turn([], { outcome: 'aborted' }), turn([]))!).toBe(true);
		expect(applyTurnPatch(undefined, { id: 't', set: [] })).toBeNull();
	});
});

describe('cuts', () => {
	it('cut text at a line break, never inside a surrogate pair', () => {
		const s = 'ab\ncd\nef';
		expect(cutText(s, 7)).toEqual({ text: 'ab\ncd', cut: { omitted: 3 } });
		const emoji = 'x'.repeat(9) + '😀' + 'y';
		const c = cutText(emoji, 10);
		expect(c.text).toBe('x'.repeat(9));
		expect(c.cut!.omitted).toBe(3);
	});
	it('bytes: head and tail fit their caps', () => {
		const s = 'æøå'.repeat(1000);
		const h = headBytes(s, 100);
		expect(utf8Length(h.text)).toBeLessThanOrEqual(100);
		expect(h.text.length + h.cut!.omitted).toBe(s.length);
		const lines = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
		const t = tailBytes(lines, 2048);
		expect(utf8Length(t.text)).toBeLessThanOrEqual(2048);
		expect(t.text.endsWith('line 499')).toBe(true);
		expect(t.text.startsWith('line ')).toBe(true);
		expect(firstLine('  one\ntwo', 300)).toBe('one');
		expect(firstLine('x'.repeat(400), 300)).toHaveLength(300);
	});
});
