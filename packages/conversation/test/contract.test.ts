// The reducers' contract (design 05, 5.2), one suite run against both: goldens, live = cold under
// random splits, never throws, stable ids and keys, removed is final, Codex monotony and epochs,
// the window. Plus diffTurn/applyTurnPatch and the wire cuts.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeReducer, type ClaudeState, type ConversationReducer } from '../src/claude.ts';
import { codexReducer, type CodexState, type ThreadEvent } from '../src/codex.ts';
import { cutText, firstLine, headBytes, tailBytes, utf8Length } from '../src/cuts.ts';
import { Turn as TurnSchema, type Turn } from '../src/model.ts';
import { applyTurnPatch, diffTurn } from '../src/patch.ts';
import { project } from '../src/project.ts';
import type { ConversationState } from '../src/state.ts';
import { claudeLines, codexEvents, golden } from './golden.ts';
import { readFileSync } from 'node:fs';

const root = join(import.meta.dirname, '../../../fixtures/conversation');
const cases = (agent: string) => (existsSync(join(root, agent)) ? readdirSync(join(root, agent)).filter((c) => existsSync(join(root, agent, c, 'turns.json'))) : []);

/** A seeded random, so a failing split can be found again. */
function rng(seed: number): () => number {
	let s = seed >>> 0;
	return () => {
		s = (s * 1664525 + 1013904223) >>> 0;
		return s / 2 ** 32;
	};
}

function splits<T>(input: readonly T[], seed: number): T[][] {
	const r = rng(seed);
	const out: T[][] = [];
	let i = 0;
	while (i < input.length) {
		const n = 1 + Math.floor(r() * Math.max(1, input.length / 3));
		out.push(input.slice(i, i + n));
		i += n;
	}
	return out;
}

interface Subject<I, S extends ConversationState> {
	name: string;
	reducer: ConversationReducer<I, S>;
	inputs: (dir: string) => I[];
	agent: 'claude' | 'codex';
}

const SUBJECTS = [
	{ name: 'claude', reducer: claudeReducer, inputs: claudeLines, agent: 'claude' } satisfies Subject<string, ClaudeState>,
	{ name: 'codex', reducer: codexReducer, inputs: codexEvents, agent: 'codex' } satisfies Subject<ThreadEvent, CodexState>,
] as const;

for (const subject of SUBJECTS) {
	const { reducer } = subject as unknown as Subject<unknown, ConversationState>;
	const inputs = subject.inputs as (dir: string) => unknown[];
	describe(`${subject.name} reducer`, () => {
		for (const c of cases(subject.agent)) {
			const dir = join(root, subject.agent, c);
			describe(c, () => {
				const input = inputs(dir);
				const cold = reducer.empty();
				reducer.reduce(cold, input);
				const coldTurns = project(cold, 'all');

				it('matches its golden, and every turn is valid wire', () => {
					expect(golden(subject.agent, dir)).toEqual(JSON.parse(readFileSync(join(dir, 'turns.json'), 'utf8')));
					for (const t of coldTurns) expect(() => TurnSchema.parse(t)).not.toThrow();
				});

				it('reads live as cold under 25 random splits, and says what changed', () => {
					for (let seed = 1; seed <= 25; seed++) {
						const live = reducer.empty();
						let before = new Map<string, string>();
						const removedEver = new Set<string>();
						for (const batch of splits(input, seed)) {
							const r = reducer.reduce(live, batch);
							const now = new Map(project(live, 'all').map((t) => [t.id, JSON.stringify(t)] as const));
							// removed: only turns that existed, never back with the same id (invariant 4).
							for (const id of r.removed) {
								expect(removedEver.has(id)).toBe(false);
								removedEver.add(id);
								expect(now.has(id)).toBe(false);
							}
							for (const id of now.keys()) expect(removedEver.has(id), `turn ${id} came back`).toBe(false);
							// Every turn whose projection changed is in `changed` (the newest may change by position only).
							for (const [id, json] of now) if (before.get(id) !== json && before.has(id)) expect(r.changed, `seed ${seed}: ${id}`).toContain(id);
							before = now;
						}
						expect(project(live, 'all'), `seed ${seed}`).toEqual(coldTurns);
					}
				});

				it('keeps turn ids and item keys stable as the input grows', () => {
					const final = new Map(coldTurns.map((t) => [t.id, new Set(t.items.map((i) => i.key))] as const));
					const s = reducer.empty();
					for (const x of input) {
						reducer.reduce(s, [x]);
						for (const t of project(s, 'all')) {
							const keys = final.get(t.id);
							if (!keys) continue; // a turn a later rewind removes
							for (const i of t.items) expect(keys.has(i.key), `${t.id}/${i.key}`).toBe(true);
						}
					}
				});
			});
		}

		it('never throws on garbage, and counts it as raw', () => {
			const s = reducer.empty();
			const junk: unknown[] = subject.agent === 'claude'
				? ['', 'not json', '42', '[]', '{"type":5}', '{"type":"user","message":null}', '{"type":"assistant","message":{"content":[null,1,{"type":"tool_use"}]}}', '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"nope"}]}}', '{"type":"brand-new"}']
				: [{ epoch: 1, gen: 1, kind: 'notification', msg: { method: 'item/started', params: { item: null } } }, { epoch: 1, gen: 1, kind: 'snapshot', msg: { thread: 5 } }, { epoch: 1, gen: 1, kind: 'request', msg: {} }, { epoch: 1, gen: 1, kind: 'notification', msg: { method: 'brand/new' } }];
			expect(() => reducer.reduce(s, junk)).not.toThrow();
			expect(Object.values(s.raw).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
		});
	});
}

describe('codex specifics', () => {
	const dirs = cases('codex').map((c) => join(root, 'codex', c));

	it('never takes a turn or a call back from an outcome (monotony, B22)', () => {
		for (const dir of dirs) {
			const s = codexReducer.empty();
			const ended = new Map<string, string>();
			const settled = new Map<string, string>();
			for (const ev of codexEvents(dir)) {
				codexReducer.reduce(s, [ev]);
				for (const t of project(s, 'all')) {
					if (ended.has(t.id)) expect(t.outcome, `${dir} ${t.id}`).toBe(ended.get(t.id));
					if (t.outcome) ended.set(t.id, t.outcome);
					for (const i of t.items) if (i.t === 'tools') for (const c of i.calls) {
						if (settled.has(c.id)) expect(['done', 'error', 'declined', 'unknown']).toContain(c.status);
						if (['done', 'error', 'declined'].includes(c.status)) settled.set(c.id, c.status);
					}
				}
			}
		}
	});

	it('ignores input from an older epoch or generation', () => {
		for (const dir of dirs) {
			const events = codexEvents(dir);
			const s = codexReducer.empty();
			codexReducer.reduce(s, events);
			const before = JSON.stringify(project(s, 'all'));
			const stale = events.filter((e) => e.kind !== 'snapshot').map((e) => ({ ...e, epoch: 0 }));
			codexReducer.reduce(s, stale);
			const older = events.filter((e) => e.kind !== 'snapshot').map((e) => ({ ...e, gen: 0 }));
			codexReducer.reduce(s, older);
			expect(JSON.stringify(project(s, 'all'))).toBe(before);
		}
	});

	it('shows a pending command approval and clears it when resolved', () => {
		const ev = (kind: ThreadEvent['kind'], msg: Record<string, unknown>): ThreadEvent => ({ epoch: 1, gen: 1, kind, msg });
		const s = codexReducer.empty();
		codexReducer.reduce(s, [
			ev('snapshot', { thread: { id: 'th', turns: [] } }),
			ev('notification', { method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu', status: 'inProgress', items: [], startedAt: 1 } } }),
			ev('notification', { method: 'item/started', params: { threadId: 'th', turnId: 'tu', item: { type: 'userMessage', id: 'u', clientId: 'gjetr:h:p1', content: [{ type: 'text', text: '<realtime_delegation><input>run the tests</input></realtime_delegation>' }] } } }),
			ev('notification', { method: 'item/started', params: { threadId: 'th', turnId: 'tu', item: { type: 'commandExecution', id: 'c', command: 'npm test', status: 'inProgress' } } }),
			ev('request', { id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu', itemId: 'c', command: 'npm test', availableDecisions: ['accept', 'cancel'] } }),
		]);
		let t = project(s, 'all', { waitingCallId: 'c' })[0]!;
		expect(t.prompt).toEqual({ text: 'run the tests', spoken: true });
		expect(t.items[0]).toMatchObject({ t: 'tools', state: 'waiting', calls: [{ id: 'c', status: 'pending' }] });
		expect(s.codex.landed.has('gjetr:h:p1')).toBe(true);
		codexReducer.reduce(s, [ev('resolved', { method: 'serverRequest/resolved', params: { threadId: 'th', requestId: 0 } })]);
		t = project(s, 'all')[0]!;
		expect(t.items[0]).toMatchObject({ state: 'running', calls: [{ status: 'running' }] });
		expect(s.codex.requests.size).toBe(0);
	});
});

describe('the window', () => {
	it('holds 100 turns and names the rest as earlier', () => {
		const lines: string[] = [];
		for (let i = 1; i <= 130; i++) {
			lines.push(JSON.stringify({ type: 'user', uuid: `u${i}`, parentUuid: i > 1 ? `a${i - 1}` : null, origin: { kind: 'human' }, message: { content: `prompt ${i}` }, timestamp: '2026-12-12T10:00:00Z' }));
			lines.push(JSON.stringify({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, message: { id: `m${i}`, content: [{ type: 'text', text: `answer ${i}` }] } }));
		}
		const s = claudeReducer.empty();
		claudeReducer.reduce(s, lines);
		expect(s.turns).toHaveLength(100);
		expect(s.earlierIds).toHaveLength(30);
		const turns = project(s, 'all');
		expect(turns[0]!.n).toBe(31);
		expect(turns.at(-1)!.n).toBe(130);
	});
});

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
		const s = claudeReducer.empty();
		const lines = [JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, origin: { kind: 'human' }, message: { content: 'go' } })];
		for (let i = 0; i < 80; i++) {
			lines.push(JSON.stringify({ type: 'assistant', uuid: `a${i}`, message: { id: `m${i}`, content: [{ type: 'tool_use', id: `c${i}`, name: 'Bash', input: { command: `run ${i}` } }] } }));
			lines.push(JSON.stringify({ type: 'user', uuid: `r${i}`, message: { content: [{ type: 'tool_result', tool_use_id: `c${i}`, content: 'x'.repeat(3000) }] } }));
		}
		claudeReducer.reduce(s, lines);
		const t = project(s, 'all')[0]!;
		expect(utf8Length(JSON.stringify(t))).toBeLessThanOrEqual(96 * 1024);
		const calls = t.items.flatMap((i) => (i.t === 'tools' ? i.calls : []));
		expect(calls[0]!.output).toBeUndefined();
		expect(calls[0]!.outputCut).toBeDefined();
		expect(calls.at(-1)!.output).toBeDefined();
	});
});
