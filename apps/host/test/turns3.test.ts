// The plugin's turns as protocol 3 carries them (session/turns3.ts): keys that stay while a turn grows,
// long strings cut with the cut's path, a turn past its soft size cut harder, live as v1 has it.
import { describe, expect, it } from 'vitest';
import type { Turn as PluginTurn } from '@gjetr/plugin/turns';
import { Turn3 } from '@gjetr/protocol/v3';
import { MAX_ENTRIES, turn3, turns3, TURN_SOFT_BYTES } from '../src/session/turns3.ts';

const tool = (id: string, result: string) => ({ kind: 'tool' as const, id, name: 'Bash', input: { command: 'ls' }, result, status: 'done' as const, notification: null, report: null });
const turn = (id: string, entries: PluginTurn['entries'], o: Partial<PluginTurn> = {}): PluginTurn => ({ id, prompt: 'p', entries, headings: [], ...o });

describe('turns3', () => {
	it('keys entries by their own id, else kind and place; repeats get a count', () => {
		const t = turn3(turn('u1', [
			{ kind: 'text', messageId: 'm1', text: 'a' },
			{ kind: 'text', messageId: 'm1', text: 'b' },
			tool('c1', 'ok') as never,
			{ kind: 'steer', text: 's' },
		]), { n: 1, live: false });
		Turn3.parse(t);
		expect(t.entries.map((e) => e.key)).toEqual(['x:m1', 'x:m1#1', 'c:c1', 'steer:3']);
	});

	it('counts the failed calls of a turn, also those past the entries it carries', () => {
		const failed = (id: string) => ({ ...tool(id, 'boom'), status: 'error' as const });
		expect(turn3(turn('u1', [tool('c1', 'ok') as never]), { n: 1, live: false })).not.toHaveProperty('failedCalls');
		const t = turn3(turn('u2', [failed('c1') as never, ...Array.from({ length: MAX_ENTRIES }, (_, i) => tool(`c${i + 2}`, 'ok') as never), failed('cx') as never]), { n: 2, live: false });
		Turn3.parse(t);
		expect(t.entries.some((e) => e.key === 'c:c1')).toBe(false);
		expect(t.failedCalls).toBe(2);
	});

	it('cuts a long result and says where and how much', () => {
		const long = 'x'.repeat(40_000);
		const t = turn3(turn('u1', [tool('c1', long) as never]), { n: 1, live: false });
		const e = t.entries[0]!;
		expect(e.kind === 'tool' && e.result!.length).toBe(32 * 1024);
		expect(e.cuts).toEqual([{ path: ['result'], omitted: 40_000 - 32 * 1024 }]);
	});

	it('cuts a turn past its soft size harder', () => {
		const entries = Array.from({ length: 20 }, (_, i) => tool(`c${i}`, 'y'.repeat(30_000)) as never);
		const t = turn3(turn('u1', entries), { n: 1, live: false });
		expect(JSON.stringify(t).length).toBeLessThan(TURN_SOFT_BYTES);
		expect(t.entries.every((e) => e.cuts?.length === 1)).toBe(true);
	});

	it('carries what was said whole, however much the turn holds', () => {
		const said = 'word '.repeat(10_000);
		const work = Array.from({ length: 500 }, (_, i) => tool(`c${i}`, 'y'.repeat(30_000)) as never);
		const plan = { ...tool('plan', 'ok'), name: 'ExitPlanMode', input: { plan: said } };
		const entries = [{ kind: 'text', messageId: 'm1', text: said } as never, plan as never, ...work, { kind: 'steer', text: said } as never, { kind: 'text', messageId: 'm2', text: said } as never];
		const t = turn3({ ...turn('u1', entries), prompt: said }, { n: 1, live: false });
		Turn3.parse(t);
		expect(t.prompt).toBe(said);
		expect(t.entries.flatMap((e) => (e.kind === 'text' || e.kind === 'steer' ? [e.text] : []))).toEqual([said, said, said]);
		expect(t.entries.find((e) => e.key === 'c:plan')).toMatchObject({ input: { plan: said } });
		// The work gives way instead: its oldest go, and the rest is cut.
		expect(t.entries.some((e) => e.key === 'c:c0')).toBe(false);
		expect(t.entries.some((e) => e.key === 'c:c499')).toBe(true);
		expect(t.cuts?.map((c) => c.path)).toEqual([['entries']]);
	});

	it('a Claude turn is live only while newest and the runtime does not say it stopped; a Codex turn until it ends', () => {
		const ts = [turn('u1', []), turn('u2', [])];
		expect(turns3(ts, { agent: 'claude-code', before: 3 }).map((t) => [t.n, t.live])).toEqual([[4, false], [5, true]]);
		expect(turns3(ts, { agent: 'claude-code', before: 0, working: false }).map((t) => t.live)).toEqual([false, false]);
		expect(turns3([turn('u1', []), turn('u2', [], { outcome: 'completed' })], { agent: 'codex', before: 0 }).map((t) => t.live)).toEqual([true, false]);
		expect(turns3(ts, { agent: 'codex', before: 0, promptImages: (id) => (id === 'u2' ? 2 : undefined) })[1]!.promptImages).toBe(2);
	});
});

describe('turns3 caps', () => {
	it('carries the newest entries of a turn with too many, keeping their keys, and says how many went', () => {
		const entries = Array.from({ length: 450 }, (_, i) => tool(`c${i}`, 'ok') as never);
		const t = turn3(turn('u1', entries), { n: 1, live: false });
		expect(t.entries.length).toBe(400);
		expect(t.entries[0]!.key).toBe('c:c50');
		expect(t.cuts).toEqual([{ path: ['entries'], omitted: 50 }]);
		Turn3.parse(t);
	});

	it('cuts a large value of a call\'s input that is not a string, as its JSON', () => {
		const big = { kind: 'tool' as const, id: 'c1', name: 'Write', input: { edits: Array.from({ length: 2000 }, (_, i) => ({ old: `a${i}`, new: `b${i}` })) }, result: 'ok', status: 'done' as const, notification: null, report: null };
		const t = turn3(turn('u1', [big as never]), { n: 1, live: false });
		const e = t.entries[0]!;
		expect(e.kind === 'tool' && typeof e.input.edits).toBe('string');
		expect(e.cuts?.[0]?.path).toEqual(['input', 'edits']);
	});
});
