// What the host makes of a source (plan samling, step 1.5): the plugin's reducers fold it, the host's
// projection makes the wire's turns. Held against fixtures/conversation/<agent>/<case>/turns.json, and by
// the invariants a client leans on: reading in pieces gives what reading at once gives, with every change
// said; ids and keys stay as the source grows; nothing throws. The reducers' own rules are tested where
// they live, in the plugin.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { project, Turn as TurnSchema } from '@gjetr-live/conversation';
import { ClaudeFold, claudeLines, CodexFold, codexRecording, golden, type Fold, type RecordedLine } from './golden.ts';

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

interface Subject<I> {
	agent: 'claude' | 'codex';
	fold: () => Fold<I>;
	inputs: (dir: string) => I[];
	junk: I[];
}

const SUBJECTS: [Subject<string>, Subject<RecordedLine>] = [
	{
		agent: 'claude', fold: () => new ClaudeFold(), inputs: claudeLines,
		junk: ['', 'not json', '42', '[]', '{"type":5}', '{"type":"user","message":null}', '{"type":"assistant","message":{"content":[null,1,{"type":"tool_use"}]}}', '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"nope"}]}}', '{"type":"brand-new"}'],
	},
	{
		agent: 'codex', fold: () => new CodexFold(), inputs: codexRecording,
		junk: [
			{ dir: 'out', msg: { id: 1, method: 'thread/resume' } },
			{ dir: 'in', msg: { id: 1, result: { thread: { id: 'th', turns: [] } } } },
			{ dir: 'in', msg: { method: 'item/started', params: { item: null } } },
			{ dir: 'in', msg: { method: 'turn/started', params: { threadId: 'th', turn: 5 } } },
			{ dir: 'in', msg: { id: 7, method: 'item/commandExecution/requestApproval' } },
			{ dir: 'in', msg: { method: 'brand/new', params: {} } },
			{ dir: 'out', msg: { id: 2, method: 'thread/resume' } },
			{ dir: 'in', msg: { id: 2, result: { thread: 5 } } },
		],
	},
];

for (const subject of SUBJECTS as unknown as Subject<unknown>[]) {
	describe(`${subject.agent}: source to wire turns`, () => {
		for (const c of cases(subject.agent)) {
			const dir = join(root, subject.agent, c);
			describe(c, () => {
				const input = subject.inputs(dir);
				const cold = subject.fold();
				cold.feed(input);
				const coldTurns = project(cold.state, 'all');

				it('matches its golden, and every turn is valid wire', () => {
					expect(JSON.parse(JSON.stringify(golden(subject.agent, dir)))).toEqual(JSON.parse(readFileSync(join(dir, 'turns.json'), 'utf8')));
					for (const t of coldTurns) expect(() => TurnSchema.parse(t)).not.toThrow();
				});

				it('reads in pieces as at once under 25 random splits, and says what changed', () => {
					for (let seed = 1; seed <= 25; seed++) {
						const live = subject.fold();
						let before = new Map<string, string>();
						for (const batch of splits(input, seed)) {
							const r = live.feed(batch);
							const turns = project(live.state, 'all');
							const now = new Map(turns.map((t) => [t.id, JSON.stringify({ ...t, n: 0 })] as const));
							for (const id of r.removed) expect(now.has(id), `seed ${seed}: removed ${id} is still there`).toBe(false);
							// Every turn whose projection changed is in `changed`: the draft kept for a turn not said changed
							// is still right. The turn that stopped being the newest may change by position only.
							const was = [...before.keys()].at(-1);
							for (const [id, json] of now) if (before.has(id) && before.get(id) !== json && id !== was) expect(r.changed, `seed ${seed}: ${id}`).toContain(id);
							before = now;
						}
						expect(project(live.state, 'all'), `seed ${seed}`).toEqual(coldTurns);
					}
				});

				it('keeps item keys stable as the source grows', () => {
					const final = new Map(coldTurns.map((t) => [t.id, new Set(t.items.map((i) => i.key))] as const));
					const s = subject.fold();
					for (const x of input) {
						s.feed([x]);
						for (const t of project(s.state, 'all')) {
							const keys = final.get(t.id);
							if (!keys) continue; // a turn a later rewind removes, or one that gets its own id later
							for (const i of t.items) expect(keys.has(i.key), `${t.id}/${i.key}`).toBe(true);
						}
					}
				});
			});
		}

		it('never throws on garbage', () => {
			const s = subject.fold();
			expect(() => s.feed(subject.junk)).not.toThrow();
			expect(() => project(s.state, 'all')).not.toThrow();
		});
	});
}

describe('codex specifics', () => {
	const dirs = cases('codex').map((c) => join(root, 'codex', c));

	it('never takes a turn or a call back from an outcome (monotony, B22)', () => {
		for (const dir of dirs) {
			const s = new CodexFold();
			const ended = new Map<string, string>();
			const settled = new Map<string, string>();
			for (const line of codexRecording(dir)) {
				s.feed([line]);
				for (const t of project(s.state, 'all')) {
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

	it('ignores input from an older connection or generation', () => {
		for (const dir of dirs) {
			const lines = codexRecording(dir);
			const s = new CodexFold();
			s.feed(lines);
			const before = JSON.stringify(project(s.state, 'all'));
			const facts = JSON.stringify(s.state.facts);
			for (const l of lines) {
				if (l.dir !== 'in' || typeof l.msg.method !== 'string') continue;
				if (l.msg.id !== undefined) {
					s.thread.request(0, s.thread.gen, { id: l.msg.id, method: l.msg.method, params: l.msg.params });
					s.thread.request(s.thread.epoch, s.thread.gen - 1, { id: l.msg.id, method: l.msg.method, params: l.msg.params });
				} else {
					s.thread.notification(0, s.thread.gen, l.msg.method, l.msg.params);
					s.thread.notification(s.thread.epoch, s.thread.gen - 1, l.msg.method, l.msg.params);
				}
			}
			expect(s.thread.snapshot(0, s.thread.gen, { thread: { id: 'other', turns: [] }, model: 'other' })).toEqual({ changed: [], removed: [] });
			expect(JSON.stringify(project(s.state, 'all'))).toBe(before);
			expect(JSON.stringify(s.state.facts)).toBe(facts);
		}
	});

	it('shows a pending command approval and clears it when resolved', () => {
		const s = new CodexFold();
		const inn = (msg: RecordedLine['msg']): RecordedLine => ({ dir: 'in', msg });
		s.feed([
			{ dir: 'out', msg: { id: 1, method: 'thread/resume' } },
			inn({ id: 1, result: { thread: { id: 'th', turns: [] } } }),
			inn({ method: 'turn/started', params: { threadId: 'th', turn: { id: 'tu', status: 'inProgress', items: [], startedAt: 1 } } }),
			inn({ method: 'item/started', params: { threadId: 'th', turnId: 'tu', item: { type: 'userMessage', id: 'u', clientId: 'gjetr:h:p1', content: [{ type: 'text', text: '<realtime_delegation><input>run the tests</input></realtime_delegation>' }] } } }),
			inn({ method: 'item/started', params: { threadId: 'th', turnId: 'tu', item: { type: 'commandExecution', id: 'c', command: 'npm test', status: 'inProgress' } } }),
			inn({ id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu', itemId: 'c', command: 'npm test', availableDecisions: ['accept', 'cancel'] } }),
		]);
		let t = project(s.state, 'all', { waitingCallId: 'c' })[0]!;
		expect(t.prompt).toEqual({ text: 'run the tests', spoken: true });
		expect(t.items[0]).toMatchObject({ t: 'tools', state: 'waiting', calls: [{ id: 'c', status: 'pending' }] });
		expect(s.thread.pending()).toMatchObject({ key: '1:0', itemId: 'c', method: 'item/commandExecution/requestApproval' });
		expect(s.thread.landed.has('gjetr:h:p1')).toBe(true);
		expect(s.feed([inn({ method: 'serverRequest/resolved', params: { threadId: 'th', requestId: 0 } })])).toEqual({ changed: ['tu'], removed: [] });
		t = project(s.state, 'all')[0]!;
		expect(t.items[0]).toMatchObject({ state: 'running', calls: [{ status: 'running' }] });
		expect(s.thread.requests.size).toBe(0);
	});

	it('drops the requests of an older connection at a new snapshot, and reads the session facts off the raw answers', () => {
		const s = new CodexFold();
		s.feed([
			{ dir: 'out', epoch: 1, msg: { id: 1, method: 'thread/resume' } },
			{ dir: 'in', epoch: 1, msg: { id: 1, result: { thread: { id: 'th', turns: [], name: 'A title', cwd: '/w', cliVersion: '0.174.0', gitInfo: { branch: 'main' } }, model: 'gpt-x', reasoningEffort: 'high', approvalPolicy: 'on-request', sandbox: { type: 'workspaceWrite' } } } },
			{ dir: 'in', epoch: 1, msg: { id: 5, method: 'item/commandExecution/requestApproval', params: { threadId: 'th', turnId: 'tu', itemId: 'c' } } },
			{ dir: 'in', epoch: 1, msg: { method: 'thread/tokenUsage/updated', params: { threadId: 'th', tokenUsage: { last: { totalTokens: 1200 }, modelContextWindow: 200_000 } } } },
			{ dir: 'in', epoch: 1, msg: { method: 'brand/new', params: { threadId: 'th' } } },
		]);
		expect(s.thread.pending()?.rpcId).toBe(5);
		expect(s.state.facts).toEqual({
			title: 'A title', cwd: '/w', version: '0.174.0', branch: 'main', model: { value: 'gpt-x', asOf: 'live' }, effort: { value: 'high', asOf: 'live' },
			codexMode: { approvalPolicy: 'on-request', sandbox: 'workspaceWrite' }, context: { used: 1200, window: 200_000, windowSource: 'agent' },
		});
		expect(s.state.raw).toEqual({ 'brand/new': 1 });
		s.feed([{ dir: 'out', epoch: 2, msg: { id: 1, method: 'thread/resume' } }, { dir: 'in', epoch: 2, msg: { id: 1, result: { thread: { id: 'th', turns: [] } } } }]);
		expect(s.thread.pending()).toBeNull();
	});
});

describe('the window', () => {
	it('holds 100 turns and names the rest as earlier', () => {
		const lines: string[] = [];
		for (let i = 1; i <= 130; i++) {
			lines.push(JSON.stringify({ type: 'user', uuid: `u${i}`, parentUuid: i > 1 ? `a${i - 1}` : null, origin: { kind: 'human' }, message: { content: `prompt ${i}` }, timestamp: '2026-12-12T10:00:00Z' }));
			lines.push(JSON.stringify({ type: 'assistant', uuid: `a${i}`, parentUuid: `u${i}`, message: { id: `m${i}`, content: [{ type: 'text', text: `answer ${i}` }] } }));
		}
		const f = new ClaudeFold();
		f.feed(lines);
		const s = f.state;
		expect(s.turns).toHaveLength(100);
		expect(s.earlierIds).toHaveLength(30);
		const turns = project(s, 'all');
		expect(turns[0]!.n).toBe(31);
		expect(turns.at(-1)!.n).toBe(130);
	});
});
