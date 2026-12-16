// The wire layer's contract (design 05, 4): project() from the draft (grouping, numbering, the runtime's
// word on the newest turn, the caps), diffTurn/applyTurnPatch, and the cuts. What a source becomes is the
// host's (apps/host/test/conversation.test.ts): the plugin's reducers read it.
import { describe, expect, it } from 'vitest';
import { cutText, firstLine, headBytes, tailBytes, utf8Length } from '../src/cuts.ts';
import { Turn as TurnSchema, type Turn } from '../src/model.ts';
import { applyTurnPatch, diffTurn } from '../src/patch.ts';
import { project } from '../src/project.ts';
import { emptyBase, type ConversationState, type DraftCall, type DraftTurn, type Entry } from '../src/state.ts';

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
	it('a turn stays under 96 KiB: outputs of the oldest calls go first', () => {
		const entries: Entry[] = Array.from({ length: 80 }, (_, i) => ({
			t: 'call' as const, id: `c${i}`,
			call: { id: `c${i}`, kind: 'command' as const, name: 'Bash', title: `run ${i}`, status: 'done' as const, output: 'x'.repeat(3000) },
		}));
		const turn: DraftTurn = { id: 'u', prompt: { text: 'go' }, entries, byId: new Map(entries.map((e) => [e.id, e] as const)), live: true };
		const s: ConversationState = { ...emptyBase(), turns: [turn], byId: new Map([[turn.id, turn]]) };
		const t = project(s, 'all')[0]!;
		expect(utf8Length(JSON.stringify(t))).toBeLessThanOrEqual(96 * 1024);
		const calls = t.items.flatMap((i) => (i.t === 'tools' ? i.calls : []));
		expect(calls[0]!.output).toBeUndefined();
		expect(calls[0]!.outputCut).toBeDefined();
		expect(calls.at(-1)!.output).toBeDefined();
	});
});

describe('project', () => {
	const call = (id: string, o: Partial<DraftCall> = {}): Entry => ({ t: 'call', id, call: { id, kind: 'read', name: 'Read', title: `/w/${id}`, status: 'done', ...o } });
	const state = (turns: DraftTurn[], earlierIds: string[] = []): ConversationState => ({ ...emptyBase(), turns, byId: new Map(turns.map((t) => [t.id, t] as const)), earlierIds });
	const draft = (id: string, entries: Entry[], o: Partial<DraftTurn> = {}): DraftTurn => ({ id, prompt: { text: id }, entries, byId: new Map(entries.map((e) => [e.id, e] as const)), live: false, ...o });

	it('groups a run of calls under its first call, and ends the run at anything visible', () => {
		const t = project(state([draft('a', [call('c1'), call('c2', { kind: 'command', status: 'error' }), { t: 'text', id: 'm1', md: 'so' }, { t: 'text', id: 'm2', md: '  ' }, call('c3')])]), 'all')[0]!;
		expect(t.items.map((i) => i.key)).toEqual(['g:c1', 'text:m1', 'g:c3']);
		expect(t.items[0]).toMatchObject({ t: 'tools', state: 'settled', counts: { read: 1, command: 1 }, failed: 1 });
		expect(() => TurnSchema.parse(t)).not.toThrow();
	});

	it('numbers turns after the earlier ones, and lets the runtime end the newest turn only', () => {
		const s = state([draft('a', [], { live: true }), draft('b', [call('c1', { status: 'running' })], { live: true })], ['x', 'y']);
		expect(project(s, 'all').map((t) => [t.id, t.n, t.live])).toEqual([['a', 3, true], ['b', 4, true]]);
		const idle = project(s, 'all', { working: false });
		expect(idle.map((t) => t.live)).toEqual([true, false]);
		// A call the turn left running is not known to have ended.
		expect(idle[1]!.items[0]).toMatchObject({ calls: [{ id: 'c1', status: 'unknown' }] });
		expect(project(s, ['b']).map((t) => t.id)).toEqual(['b']);
		expect(project(s, 'all', { waitingCallId: 'c1' })[1]!.items[0]).toMatchObject({ state: 'waiting' });
	});
});
