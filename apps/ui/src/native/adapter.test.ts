import { describe, expect, it } from 'vitest';
import type { PendingRequest as HostRequest, ToolCall, Turn as HostTurn } from '@gjetr-live/conversation';
import { CLAUDE_FORMAT } from '@plugin/agents/claude/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import { searchSources, todoList, toolLine } from '@plugin/native/toolCalls';
import { waitingCard } from '@plugin/native/waitingCard';
import type { ToolEntry } from '@plugin/native/conversation';
import { agentStatus, hostAnswer, pluginInfo, pluginTurn, splitAnswer, toolEntry, waitingFacts, withPendingInput } from './adapter';
import { HostSession } from './hostSession';
import { frames, sessionCase, sessionCases } from './testing/fixtures';

const call = (over: Partial<ToolCall>): ToolCall => ({ id: 'c1', kind: 'command', name: 'Bash', title: 'npm test', status: 'done', ...over });

describe('every fixture session converts', () => {
	for (const name of sessionCases()) {
		it(name, () => {
			const { open, script } = sessionCase(name);
			const s = new HostSession();
			s.apply(open);
			for (const on of [undefined, ...new Set(script.map((l) => l.on).filter((o): o is string => !!o))]) {
				for (const f of frames(script, on, { rev: open.rev, key: open.sessionKey })) s.apply(f);
			}
			for (const t of s.view!.turns) {
				const turn = pluginTurn(t, s.view!.agent);
				expect(turn.id).toBe(t.id);
				for (const e of turn.entries) expect(e.kind).toMatch(/^(text|thinking|tool|steer|image|compaction|notice|shell|resume)$/);
			}
			expect(pluginInfo(s.view!.info).cwd).toBe(s.view!.info.cwd);
		});
	}
});

describe('tool calls', () => {
	it('puts the title under the field the plugin shows for its kind', () => {
		expect(toolLine(toolEntry(call({}), 'claude-code'), '', CLAUDE_FORMAT)).toBe('Bash npm test');
		expect(toolLine(toolEntry(call({ kind: 'read', name: 'Read', title: '/w/src/a.ts' }), 'claude-code'), '/w', CLAUDE_FORMAT)).toBe('Read src/a.ts');
		expect(toolLine(toolEntry(call({ kind: 'search', name: 'Grep', title: 'TODO' }), 'claude-code'), '', CLAUDE_FORMAT)).toBe('Grep TODO');
		expect(toolEntry(call({ kind: 'web', name: 'WebFetch', title: 'https://x.test/a' }), 'claude-code').input).toEqual({ url: 'https://x.test/a' });
		expect(toolEntry(call({ kind: 'mcp', name: 'mcp__gh__issue', title: 'gh · issue' }), 'claude-code').input).toEqual({});
		expect(toolEntry(call({ kind: 'mcp', name: 'mcpToolCall', title: 'gh · issue' }), 'codex').input).toEqual({ description: 'gh · issue' });
	});

	it('keeps a running call unanswered, and an answered one with its output', () => {
		expect(toolEntry(call({ status: 'running' }), 'claude-code').result).toBeNull();
		expect(toolEntry(call({ status: 'done' }), 'claude-code').result).toBe('');
		expect(toolEntry(call({ output: 'ok', outputCut: { omitted: 5 } }), 'claude-code').result).toBe('…\nok');
	});

	it('gives a Codex command its row with the exit code, and an unknown item its raw JSON', () => {
		const cmd = toolEntry(call({ name: 'commandExecution', exitCode: 2, output: 'boom' }), 'codex');
		expect(cmd.row).toEqual({ kind: 'command', exitCode: 2 });
		expect(toolLine(cmd, '', CODEX_VOCABULARY)).toBe('Command npm test');
		const item = toolEntry(call({ kind: 'other', name: 'imageView', title: 'imageView', raw: '{"a":1}' }), 'codex');
		expect(item.row).toEqual({ kind: 'item' });
		expect(item.result).toBe('{"a":1}');
	});

	it('carries a subagent and its report', () => {
		const e = toolEntry(call({ kind: 'agent', name: 'Task', title: 'Find it', subagent: { label: 'Find it', running: true, calls: 3, latest: 'Reading', reportMd: 'Found', reportCut: { omitted: 9 } } }), 'claude-code');
		expect(e.subagent).toMatchObject({ running: true, calls: 3, latest: { kind: 'text', text: 'Reading' } });
		expect(e.report).toMatch(/^Found\n\n\*… 9 more characters/);
	});
});

describe('items', () => {
	const turn = (items: HostTurn['items'], agent: 'claude-code' | 'codex' = 'claude-code') =>
		pluginTurn({ id: 't', n: 1, prompt: { text: 'Go', cut: { omitted: 12 } }, items, live: false, endedAt: '2026-12-14T00:00:02Z', startedAt: '2026-12-14T00:00:00Z' }, agent);

	it('says what the host cut, and keeps the times and headings', () => {
		const t = turn([{ key: 'a', t: 'text', md: '# Done\n\nAll of it', cut: { omitted: 1200 } }]);
		expect(t.prompt).toMatch(/^Go\n\n\*… 12 more characters are not shown on the phone\.\*$/);
		expect(t.entries[0]).toMatchObject({ kind: 'text', text: expect.stringContaining('1,200 more characters') });
		expect(t.headings).toEqual([{ level: 1, text: 'Done' }]);
		expect(t).toMatchObject({ ts: '2026-12-14T00:00:00Z', endTs: '2026-12-14T00:00:02Z' });
	});

	it('carries how the turn ended, how long it worked and waited, and what the prompt was', () => {
		const t = pluginTurn(
			{
				id: 't', n: 1, prompt: { text: 'Go', mode: 'plan', spoken: true }, live: false, outcome: 'completed',
				startedAt: '2026-12-14T00:00:00Z', endedAt: '2026-12-14T00:01:00Z', workedMs: 40_000, waitedMs: 20_000,
				items: [
					{ key: 'n1', t: 'notice', text: 'Usage limit reached', tone: 'warn', at: '2026-12-14T00:00:30Z' },
					{ key: 'n2', t: 'notice', text: 'Resumed', tone: 'info', at: '2026-12-14T00:00:31Z' },
					{ key: 's1', t: 'steer', text: 'faster', spoken: true },
					{ key: 'k1', t: 'compaction', md: null, trigger: 'auto', preTokens: 150_000, postTokens: 9000 },
					{ key: 'g1', t: 'tools', state: 'settled', counts: { command: 1 }, failed: 0, calls: [call({ durationMs: 1234 })] },
				],
			},
			'claude-code',
		);
		expect(t).toMatchObject({ endedTs: '2026-12-14T00:01:00Z', endTs: '2026-12-14T00:01:00Z', workedMs: 40_000, waitedMs: 20_000, promptFacts: { mode: 'plan', spoken: true } });
		expect(t.entries).toMatchObject([
			{ kind: 'notice', tone: 'warn' },
			{ kind: 'notice', text: 'Resumed' },
			{ kind: 'steer', spoken: true },
			{ kind: 'compaction', trigger: 'auto', preTokens: 150_000, postTokens: 9000 },
			{ kind: 'tool', durationMs: 1234 },
		]);
		expect(t.entries[1]).not.toHaveProperty('tone');
		// A turn with none of it says none of it.
		const plain = turn([]);
		for (const k of ['workedMs', 'waitedMs', 'promptFacts']) expect(plain).not.toHaveProperty(k);
	});

	it('makes a change a write or an edit of its path, or a Codex fileChange', () => {
		const [edit] = turn([{ key: 'c', t: 'change', path: '/w/a.ts', op: 'edited', status: 'done' }]).entries as ToolEntry[];
		expect(edit).toMatchObject({ name: 'Edit', input: { file_path: '/w/a.ts' }, result: '' });
		const [write] = turn([{ key: 'c', t: 'change', path: '/w/b.ts', op: 'created', status: 'running' }]).entries as ToolEntry[];
		expect(write).toMatchObject({ name: 'Write', result: null });
		const [codex] = turn([{ key: 'c', t: 'change', path: 'b.ts', op: 'deleted', status: 'done' }], 'codex').entries as ToolEntry[];
		expect(codex).toMatchObject({ name: 'fileChange', input: { changes: [{ path: 'b.ts', kind: 'delete' }] } });
	});

	it('gives search sources as the Links line the plugin reads', () => {
		const [search] = turn([{ key: 's', t: 'sources', query: 'q', links: [{ url: 'https://a.test/', title: 'A' }, { url: 'https://b.test/' }] }]).entries as ToolEntry[];
		expect(searchSources(search!.result)).toEqual([
			{ title: 'A', url: 'https://a.test/' },
			{ title: 'https://b.test/', url: 'https://b.test/' },
		]);
	});

	it('gives a to-do list as the plugin reads one, for either agent', () => {
		const items = [{ text: 'One', status: 'completed' as const }, { text: 'Two', status: 'in_progress' as const }];
		const [claude] = turn([{ key: 'd', t: 'todo', items }]).entries as ToolEntry[];
		expect(todoList(claude!, CLAUDE_FORMAT)?.map((i) => i.status)).toEqual(['completed', 'in_progress']);
		const [codex] = turn([{ key: 'd', t: 'todo', items }], 'codex').entries as ToolEntry[];
		expect(todoList(codex!, CODEX_VOCABULARY)).toHaveLength(2);
	});

	it('shows a plan as prose with how it was answered, and a turn diff on the turn', () => {
		const t = turn([
			{ key: 'p', t: 'plan', md: '1. Do it', outcome: 'rejected', feedback: 'smaller' },
			{ key: 'd', t: 'diff', unified: '--- a\n+++ b', files: ['a'] },
		]);
		expect(t.entries).toEqual([
			{ kind: 'text', messageId: 'p', text: '1. Do it' },
			{ kind: 'notice', text: 'Plan sent back: smaller', at: '' },
		]);
		expect(t.diff).toBe('--- a\n+++ b');
	});

	it('says how many calls of a group were left out', () => {
		const t = turn([{ key: 'g', t: 'tools', state: 'settled', counts: {}, failed: 0, calls: [call({})], more: 4 }]);
		expect(t.entries.at(-1)).toEqual({ kind: 'notice', text: '4 more calls in this group are not shown on the phone.', at: '' });
	});
});

describe('the waiting card', () => {
	const codex = sessionCase('codex-approval').open;
	const question = sessionCase('claude-question').open;

	it('answers a Codex approval on the plugin’s managed card', () => {
		const facts = waitingFacts(codex.pending);
		expect(facts.request?.managed).toEqual({ state: 'open', waiting: false, stillAsking: false, answers: ['allow', 'deny'], supported: true, asking: null });
		const card = waitingCard({ request: facts.request, hasTranscript: true, turns: [], vaultPath: '', format: CODEX_VOCABULARY });
		expect(card.title).toBe('Waiting for you');
		expect(card.body).toBe((codex.pending as Extract<HostRequest, { kind: 'codex-command' }>).command);
		expect(hostAnswer({ type: 'allow' }, codex.pending!)).toEqual({ t: 'codex', decision: 'accept' });
		expect(hostAnswer({ type: 'deny' }, codex.pending!)).toEqual({ t: 'codex', decision: 'decline' });
		expect(hostAnswer({ type: 'allow-session' }, codex.pending!)).toBeNull();
	});

	it('shows a Claude question the host cannot answer yet, with its options, off the dangling call', () => {
		const facts = waitingFacts(question.pending);
		expect(facts).toMatchObject({ request: null, blockKind: 'question', answeredByProtocol: false });
		const turns = withPendingInput(question.turns.map((t) => pluginTurn(t, 'claude-code')), question.pending);
		const card = waitingCard({ request: null, blockKind: facts.blockKind, hasTranscript: true, turns, vaultPath: '', format: CLAUDE_FORMAT });
		const asked = (question.pending as Extract<HostRequest, { kind: 'question' }>).questions[0]!;
		expect(card).toMatchObject({ kind: 'question', body: asked.question });
		expect(card.options.map((o) => o.label)).toEqual(asked.options.map((o) => o.label));
	});

	it('answers a Claude question once the host says it can', () => {
		const pending = { ...question.pending!, answerable: { now: 'yes', voice: true } } as HostRequest;
		const facts = waitingFacts(pending);
		expect(facts.request).toMatchObject({ kind: 'question', toolUseId: pending.id });
		const q = (pending as Extract<HostRequest, { kind: 'question' }>).questions;
		const labels = q[0]!.options.map((o) => o.label);
		const answer = hostAnswer({ type: 'answer', answers: { [q[0]!.question]: `${labels[0]}, my own words` } }, pending);
		expect(answer).toEqual({ t: 'choose', answers: [{ chosen: [labels[0]], other: 'my own words' }, ...q.slice(1).map(() => ({ chosen: [] }))] });
		expect(hostAnswer({ type: 'dismiss' }, pending)).toEqual({ t: 'dismiss' });
	});

	it('maps a Claude permission and a plan, and leaves other blocks to the terminal', () => {
		const permission: HostRequest = { kind: 'permission', id: 'tu1', answerable: { now: 'yes', voice: true }, tool: 'Bash', title: 'rm -rf build', command: 'rm -rf build', options: [{ id: 'allow', label: 'Yes' }, { id: 'allow-always', label: "Yes, and don't ask again" }, { id: 'deny', label: 'No' }] };
		expect(waitingFacts(permission).request).toMatchObject({ kind: 'permission', toolName: 'Bash', input: { command: 'rm -rf build' }, session: { lines: ["Yes, and don't ask again"] } });
		expect(hostAnswer({ type: 'allow-session' }, permission)).toEqual({ t: 'permit', option: 'allow-always' });
		const plan: HostRequest = { kind: 'plan', id: 'p1', answerable: { now: 'later', voice: false }, md: '1. Build' };
		expect(waitingFacts(plan)).toMatchObject({ request: null, plan: '1. Build', answeredByProtocol: false });
		expect(hostAnswer({ type: 'reject-plan', feedback: 'no' }, { ...plan, answerable: { now: 'yes', voice: true } })).toEqual({ t: 'plan', decision: 'revise', feedback: 'no' });
		expect(waitingFacts({ kind: 'other', id: 'o', answerable: { now: 'terminal', voice: false }, label: 'x' })).toMatchObject({ request: null, answeredByProtocol: true });
		expect(waitingFacts({ kind: 'trust', id: 'tr', answerable: { now: 'terminal', voice: false }, folder: '/w' }).blockKind).toBeNull();
		expect(waitingFacts({ kind: 'trust', id: 'tr', answerable: { now: 'yes', voice: false }, folder: '/w' }).blockKind).toBe('trust');
	});
});

describe('splitAnswer', () => {
	it('takes options off the front, longest first, and leaves the typed words', () => {
		expect(splitAnswer('A, B', ['A', 'B', 'A, B'])).toEqual({ chosen: ['A, B'] });
		expect(splitAnswer('B, A', ['A', 'B'])).toEqual({ chosen: ['A', 'B'] });
		expect(splitAnswer('Neither of them', ['A', 'B'])).toEqual({ chosen: [], other: 'Neither of them' });
		expect(splitAnswer('', ['A'])).toEqual({ chosen: [] });
	});
});

describe('agentStatus', () => {
	const s = new HostSession();
	s.apply(sessionCase('claude-working').open);
	const view = s.view!;
	it('reads the link, the session and the terminal', () => {
		expect(agentStatus({ view, phase: 'live', attention: 'idle', link: false })).toBe('unknown');
		expect(agentStatus({ view, phase: 'waiting', attention: 'idle', link: true })).toBe('unknown');
		expect(agentStatus({ view: { ...view, turns: view.turns.map((t) => ({ ...t, live: false })) }, phase: 'live', attention: 'done', link: true })).toBe('done');
		expect(agentStatus({ view: { ...view, turns: view.turns.map((t) => ({ ...t, live: false })) }, phase: 'live', attention: null, link: true })).toBe('idle');
		expect(agentStatus({ view, phase: 'live', attention: 'working', link: true })).toBe('working');
		expect(agentStatus({ view: { ...view, pending: sessionCase('codex-approval').open.pending }, phase: 'live', attention: 'working', link: true })).toBe('blocked');
	});
});
