// Scripted sessions for the phone's and the pages' tests (design 05, 4.9 and 8): fixtures/session/<case>/
// {open.json, script.jsonl}. Synthetic: made-up paths and words, no recorded sessions. The same
// builders write the files (scripts/write-session-fixtures.ts) and serve `long-500`'s older pages.
//
// script.jsonl, one JSON object per line:
//   { "after": ms, "msg": <host message> }             played in order after open, `after` since the previous line
//   { "on": "<client t>", "after": ms, "msg": <host message> }   played when that request arrives, in order
// "$reqId" in a reaction's message stands for the request's reqId. `rev` in the files chains from the
// snapshot; a replaying host renumbers it per session.
import { cutText, headBytes, tailBytes, WIRE_LIMITS } from '../cuts.ts';
import type { Item, PendingRequest, Picker, PromptRow, SessionInfo, ToolCall, Turn, TurnPatch } from '../model.ts';
import { diffTurn } from '../patch.ts';

export type HostMsg = { v: 1; t: string; [k: string]: unknown };
export type ScriptLine = { after: number; msg: HostMsg; on?: string };
export interface SessionCase {
	name: string;
	/** The terminal it belongs to in the fake workspace. */
	addr: string;
	open: HostMsg;
	script: ScriptLine[];
}

const T0 = Date.parse('2026-12-12T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const CWD = '/home/user/code/demo';

const pick = (cur: string | null, opts: string[], enabled: boolean, why?: string): Picker => ({
	current: cur ? { id: cur, label: cur } : null,
	...(cur ? { asOf: 'live' as const } : {}),
	options: opts.map((o) => ({ id: o, label: o })),
	scopes: ['session'],
	enabled,
	...(why ? { why } : {}),
});
const PHASE3 = 'Not changeable from here yet';
export const claudeInfo = (title = 'Fix the parser'): SessionInfo => ({
	agent: 'claude-code',
	agentVersion: '2.1.318',
	title,
	cwd: CWD,
	branch: 'main',
	model: pick('claude-opus-4-5', ['claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5'], false, PHASE3),
	effort: pick('high', ['low', 'medium', 'high', 'xhigh', 'max'], false, PHASE3),
	mode: pick('default', ['default', 'acceptEdits', 'plan', 'auto'], false, PHASE3),
	context: { used: 23_000, window: 200_000, windowSource: 'runtime', warn: false },
});
export const codexInfo = (title?: string): SessionInfo => ({
	agent: 'codex',
	agentVersion: '0.174.0',
	...(title ? { title } : {}),
	cwd: CWD,
	model: pick('gpt-5.4', ['gpt-5.4', 'gpt-5.4-mini'], true),
	effort: pick('medium', ['low', 'medium', 'high'], true),
	mode: {
		...pick('ask', ['ask', 'auto-review', 'read-only', 'full-access'], true),
		options: [
			{ id: 'ask', label: 'Ask' },
			{ id: 'auto-review', label: 'Approve for me' },
			{ id: 'read-only', label: 'Read only' },
			{ id: 'full-access', label: 'Full access' },
		],
		current: { id: 'ask', label: 'Ask' },
		confirm: { 'full-access': 'Full access lets Codex run anything without asking. Turn it on?' },
	},
	context: { used: 18_500, window: 258_400, windowSource: 'agent', warn: false },
});

const call = (id: string, kind: ToolCall['kind'], name: string, title: string, status: ToolCall['status'], extra: Partial<ToolCall> = {}): ToolCall => ({ id, kind, name, title, status, ...extra });
const tools = (calls: ToolCall[], state: 'running' | 'waiting' | 'settled', durationMs?: number): Item => {
	const counts: Partial<Record<ToolCall['kind'], number>> = {};
	for (const c of calls) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
	return { key: `g:${calls[0]!.id}`, t: 'tools', state, counts, failed: calls.filter((c) => c.status === 'error').length, calls, ...(durationMs !== undefined ? { durationMs } : {}) };
};
const text = (key: string, md: string, phase?: 'commentary' | 'final'): Item => ({ key: `text:${key}`, t: 'text', md, ...(phase ? { phase } : {}) });

function doneTurn(i: number, id: string, prompt: string, answer: string, startS: number): Turn {
	return {
		id, n: i, prompt: { text: prompt },
		items: [
			tools([call(`${id}-r`, 'read', 'Read', 'src/parser.ts', 'done'), call(`${id}-c`, 'command', 'Bash', 'npm test', 'done', { exitCode: 0, output: 'Tests  12 passed (12)' })], 'settled', 4200),
			text(`${id}-a`, answer),
		],
		live: false, outcome: 'completed', startedAt: at(startS), endedAt: at(startS + 78), workedMs: 78_000,
	};
}

/** Builds a script. Timed lines and each request's reactions chain from the snapshot on their own. */
class Script {
	lines: ScriptLine[] = [];
	readonly sessionKey: string;
	#start: { rev: number; turns: Turn[] };
	#groups = new Map<string, { rev: number; turns: Map<string, Turn> }>();
	constructor(sessionKey: string, rev: number, turns: Turn[]) {
		this.sessionKey = sessionKey;
		this.#start = { rev, turns };
	}
	#group(on: string | undefined) {
		let g = this.#groups.get(on ?? '');
		if (!g) this.#groups.set(on ?? '', (g = { rev: this.#start.rev, turns: new Map(this.#start.turns.map((t) => [t.id, t])) }));
		return g;
	}
	patch(after: number, body: { turns?: Turn[]; removed?: string[]; info?: SessionInfo; pending?: PendingRequest | null; rows?: PromptRow[]; problem?: string | null }, on?: string): void {
		const g = this.#group(on);
		const patches: TurnPatch[] = [];
		for (const t of body.turns ?? []) {
			const p = diffTurn(g.turns.get(t.id), t);
			g.turns.set(t.id, t);
			if (p) patches.push(p);
		}
		for (const id of body.removed ?? []) g.turns.delete(id);
		const msg: HostMsg = {
			v: 1, t: 'session.patch', sessionKey: this.sessionKey, rev: ++g.rev,
			...(patches.length ? { turns: patches } : {}),
			...(body.removed ? { removed: body.removed } : {}),
			...(body.info ? { info: body.info } : {}),
			...(body.pending !== undefined ? { pending: body.pending } : {}),
			...(body.rows ? { rows: body.rows } : {}),
			...(body.problem !== undefined ? { problem: body.problem } : {}),
		};
		this.lines.push({ ...(on ? { on } : {}), after, msg });
	}
	say(after: number, msg: Omit<HostMsg, 'v'>, on?: string): void {
		this.lines.push({ ...(on ? { on } : {}), after, msg: { v: 1, ...msg } as HostMsg });
	}
}

function snapshot(o: { sessionKey: string; addr: string; agent: 'claude-code' | 'codex'; rev: number; info: SessionInfo; turns: Turn[]; earlier: number | 'unknown'; pending: PendingRequest | null; rows: PromptRow[]; replaces?: string; problem?: string }): HostMsg {
	return { v: 1, t: 'session.snapshot', sessionKey: o.sessionKey, ...(o.replaces ? { replaces: o.replaces } : {}), addr: o.addr, agent: o.agent, rev: o.rev, info: o.info, turns: o.turns, earlier: o.earlier, pending: o.pending, rows: o.rows, ...(o.problem ? { problem: o.problem } : {}) };
}

// ---------- the cases ----------

const CLAUDE_KEY = 'claude:00000000-0000-4000-8000-0000000000c1';

function claudeWorking(): SessionCase {
	const addr = 't6';
	const t1 = doneTurn(1, 'u-c1-1', 'Find why the parser drops the last line', 'The splitter ignores a line without a trailing newline.', 0);
	const t2 = doneTurn(2, 'u-c1-2', 'Write a test for it', 'Added `parser.test.ts` with the failing case.', 200);
	const live0: Turn = {
		id: 'u-c1-3', n: 3, prompt: { text: 'Now fix it and run the suite' },
		items: [
			{ key: 'thinking:m3', t: 'thinking', md: 'Keep the last partial line when the stream ends.', seconds: 2 },
			tools([call('tu-31', 'read', 'Read', 'src/splitter.ts', 'done'), call('tu-32', 'edit', 'Edit', 'src/splitter.ts', 'running')], 'running'),
		],
		live: true, startedAt: at(400),
	};
	const s = new Script(CLAUDE_KEY, 40, [t1, t2, live0]);
	const open = snapshot({ sessionKey: CLAUDE_KEY, addr, agent: 'claude-code', rev: 40, info: claudeInfo(), turns: [t1, t2, live0], earlier: 0, pending: null, rows: [] });
	// The edit lands as a change outside the group; a command runs, then the answer.
	const live1: Turn = { ...live0, items: [live0.items[0]!, tools([call('tu-31', 'read', 'Read', 'src/splitter.ts', 'done')], 'settled'), { key: 'change:tu-32', t: 'change', path: 'src/splitter.ts', op: 'edited', added: 3, removed: 1, status: 'done' }] };
	s.patch(1500, { turns: [live1] });
	const live2: Turn = { ...live1, items: [...live1.items, tools([call('tu-33', 'command', 'Bash', 'npm test', 'running')], 'running')] };
	s.patch(1500, { turns: [live2] });
	const live3: Turn = { ...live2, items: [...live1.items, tools([call('tu-33', 'command', 'Bash', 'npm test', 'done', { exitCode: 0, durationMs: 2100, output: ' Test Files  4 passed (4)\n      Tests  31 passed (31)' })], 'settled', 2100)] };
	s.patch(2500, { turns: [live3] });
	const done3: Turn = { ...live3, items: [...live3.items, text('m4', 'Fixed. The splitter keeps a last line without `\\n`, and all **31** tests pass.')], live: false, outcome: 'completed', endedAt: at(470), workedMs: 70_000 };
	s.patch(1500, { turns: [done3] });
	// session.prompt: a row, then the turn lands and the row goes.
	const row = (state: PromptRow['state']): PromptRow => ({ promptId: '$promptId', text: '$text', state, by: 'Pixel', at: at(500) });
	s.patch(0, { rows: [row('sending')] }, 'session.prompt');
	s.patch(400, { rows: [row('sent')] }, 'session.prompt');
	const t4: Turn = { id: 'u-c1-4', n: 4, prompt: { text: '$text' }, items: [], live: true, startedAt: at(501) };
	s.patch(1200, { turns: [t4], rows: [] }, 'session.prompt');
	const t4b: Turn = { ...t4, items: [text('m5', 'On it.')], live: false, outcome: 'completed', endedAt: at(506), workedMs: 5000 };
	s.patch(1500, { turns: [t4b] }, 'session.prompt');
	// session.interrupt: the live turn ends as aborted.
	s.say(0, { t: 'ack', reqId: '$reqId' }, 'session.interrupt');
	return { name: 'claude-working', addr, open, script: s.lines };
}

function claudeQuestion(): SessionCase {
	const addr = 't7';
	const key = 'claude:00000000-0000-4000-8000-0000000000c2';
	const t1: Turn = {
		id: 'u-c2-1', n: 1, prompt: { text: 'Add input validation to the API' },
		items: [tools([call('tu-q0', 'search', 'Grep', 'validate', 'done')], 'settled', 900), text('m1', 'Two libraries would fit. I will ask which one you want.'),
			tools([call('tu-q1', 'question', 'AskUserQuestion', 'Which validation library?', 'pending')], 'waiting')],
		live: true, startedAt: at(0),
	};
	const pending: PendingRequest = {
		kind: 'question', id: 'tu-q1', answerable: { now: 'later', why: 'Answering from here comes later. Answer in the terminal.', voice: true }, allowOther: true,
		questions: [{ header: 'Library', question: 'Which validation library?', multiSelect: false, options: [
			{ label: 'zod', description: 'Schema first, inferred types', recommended: true },
			{ label: 'valibot', description: 'Smaller bundle' },
		] }],
	};
	const s = new Script(key, 7, [t1]);
	const open = snapshot({ sessionKey: key, addr, agent: 'claude-code', rev: 7, info: claudeInfo('Input validation'), turns: [t1], earlier: 0, pending, rows: [] });
	s.say(0, { t: 'error', reqId: '$reqId', code: 'unsupported', message: 'Answering Claude from here comes later. Answer in the terminal.', fatal: false }, 'session.answer');
	return { name: 'claude-question', addr, open, script: s.lines };
}

function claudeRotate(): SessionCase {
	const addr = 't5';
	const key = 'claude:00000000-0000-4000-8000-0000000000c3';
	const next = 'claude:00000000-0000-4000-8000-0000000000c4';
	const t1 = doneTurn(1, 'u-c3-1', 'Summarise the changelog', 'Three releases, mostly fixes.', 0);
	const open = snapshot({ sessionKey: key, addr, agent: 'claude-code', rev: 3, info: claudeInfo('Changelog'), turns: [t1], earlier: 0, pending: null, rows: [] });
	const lines: ScriptLine[] = [{ after: 3000, msg: snapshot({ sessionKey: next, replaces: key, addr, agent: 'claude-code', rev: 0, info: claudeInfo(undefined as unknown as string), turns: [], earlier: 0, pending: null, rows: [] }) }];
	delete (lines[0]!.msg.info as { title?: string }).title;
	return { name: 'claude-rotate', addr, open, script: lines };
}

const BINDING = '6f1c2d3e-0000-4000-8000-00000000c0de';
const THREAD = '01a24cb7-5eb6-78d0-a369-d84e4ab75e85';
const CODEX_KEY = `codex:${BINDING}:${THREAD}`;

function codexApproval(): SessionCase {
	const addr = 't2';
	const t1: Turn = {
		id: 'turn-x1', n: 1, prompt: { text: 'hello second' }, items: [text('msg-1', 'Hello. What should I work on?', 'final')],
		live: false, outcome: 'completed', startedAt: at(0), endedAt: at(2), workedMs: 1800,
	};
	const run = call('call-h1-5', 'command', 'commandExecution', "/usr/bin/bash -lc 'npm test'", 'pending');
	const t2: Turn = { id: 'turn-x2', n: 2, prompt: { text: 'Run the tests' }, items: [{ key: 'thinking:rs-1', t: 'thinking', md: null }, tools([run], 'waiting')], live: true, startedAt: at(60) };
	const pending: PendingRequest = {
		kind: 'codex-command', id: `${BINDING}:1:0`, answerable: { now: 'yes', voice: true },
		command: "/usr/bin/bash -lc 'npm test'", cwd: CWD, decisions: ['accept', 'decline'], state: 'open',
	};
	const s = new Script(CODEX_KEY, 20, [t1, t2]);
	const open = snapshot({ sessionKey: CODEX_KEY, addr, agent: 'codex', rev: 20, info: codexInfo('hello second'), turns: [t1, t2], earlier: 0, pending, rows: [] });
	// session.answer: sent, then Codex resolves it and the command runs.
	s.say(0, { t: 'session.answered', reqId: '$reqId', ok: true, sent: 'Tillat (accept)', outcome: 'sent' }, 'session.answer');
	s.patch(0, { pending: { ...pending, state: 'sent' } }, 'session.answer');
	const t2b: Turn = { ...t2, items: [t2.items[0]!, tools([{ ...run, status: 'running' }], 'running')] };
	s.patch(300, { pending: null, turns: [t2b] }, 'session.answer');
	const t2c: Turn = { ...t2, items: [t2.items[0]!, tools([{ ...run, status: 'done', exitCode: 0, durationMs: 1400, output: 'Tests  31 passed (31)\n' }], 'settled', 1400)] };
	s.patch(1500, { turns: [t2c] }, 'session.answer');
	const t2d: Turn = { ...t2c, items: [...t2c.items, { key: 'diff:turn-x2', t: 'diff', unified: 'diff --git a/pf.txt b/pf.txt\nnew file mode 100644\n--- /dev/null\n+++ b/pf.txt\n@@ -0,0 +1 @@\n+hello pf\n', files: ['pf.txt'] }, text('msg-3', 'All 31 tests pass.', 'final')], live: false, outcome: 'completed', endedAt: at(64), workedMs: 4000 };
	s.patch(800, { turns: [t2d] }, 'session.answer');
	// session.setting: the info confirms the new value (U91).
	s.say(0, { t: 'ack', reqId: '$reqId' }, 'session.setting');
	s.patch(200, { info: { ...codexInfo('hello second'), model: { ...codexInfo().model, current: { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini' } } } }, 'session.setting');
	return { name: 'codex-approval', addr, open, script: s.lines };
}

function codexFirstMessage(): SessionCase {
	const addr = 't8';
	const draftKey = `codex:${BINDING.replace('c0de', 'f1r5')}:new`;
	const binding = BINDING.replace('c0de', 'f1r5');
	const key = `codex:${binding}:01a24cb7-0c2a-73d3-a67c-5cc1c7f62be1`;
	const open = snapshot({ sessionKey: draftKey, addr, agent: 'codex', rev: 0, info: codexInfo(), turns: [], earlier: 0, pending: null, rows: [] });
	const lines: ScriptLine[] = [];
	lines.push({ on: 'session.prompt', after: 0, msg: { v: 1, t: 'ack', reqId: '$reqId' } });
	lines.push({ on: 'session.prompt', after: 0, msg: { v: 1, t: 'session.patch', sessionKey: draftKey, rev: 1, rows: [{ promptId: '$promptId', text: '$text', state: 'sending', by: 'Pixel', at: at(0) }] } });
	const t1: Turn = { id: '01a24cb7-1fce-7ae1-9fc4-b83fba196138', n: 1, prompt: { text: '$text' }, items: [], live: true, startedAt: at(1) };
	lines.push({ on: 'session.prompt', after: 1500, msg: snapshot({ sessionKey: key, replaces: draftKey, addr: 't11', agent: 'codex', rev: 0, info: codexInfo(), turns: [t1], earlier: 0, pending: null, rows: [] }) });
	const s = new Script(key, 0, [t1]);
	const t1b: Turn = { ...t1, items: [text('msg-1', 'ok, starting.', 'final')], live: false, outcome: 'completed', endedAt: at(3), workedMs: 2000 };
	s.patch(1500, { turns: [t1b], info: codexInfo('hello b10') }, 'session.prompt');
	lines.push(...s.lines);
	return { name: 'codex-first-message', addr, open, script: lines };
}

function codexUnconfirmed(): SessionCase {
	const addr = 't9';
	const key = `codex:${BINDING.replace('c0de', 'cafe')}:01a24cb7-37a4-72e0-be41-410787a7cfbc`;
	const t1: Turn = { id: 'turn-u1', n: 1, prompt: { text: 'Count the files' }, items: [text('m1', 'There are 42 files.', 'final')], live: false, outcome: 'completed', startedAt: at(0), endedAt: at(5), workedMs: 5000 };
	const row: PromptRow = { promptId: 'p-lost-1', text: 'And the folders?', state: 'unconfirmed', by: 'Pixel', at: at(30), error: 'Codex did not confirm. Try again, or send anyway.' };
	const s = new Script(key, 9, [t1]);
	const open = snapshot({ sessionKey: key, addr, agent: 'codex', rev: 9, info: codexInfo('Count'), turns: [t1], earlier: 0, pending: null, rows: [row] });
	s.say(0, { t: 'ack', reqId: '$reqId' }, 'session.queue');
	s.patch(0, { rows: [{ ...row, state: 'sending', error: undefined as unknown as string }] }, 'session.queue');
	delete (s.lines.at(-1)!.msg.rows as PromptRow[])[0]!.error;
	const t2: Turn = { id: 'turn-u2', n: 2, prompt: { text: 'And the folders?' }, items: [text('m2', 'Seven folders.', 'final')], live: false, outcome: 'completed', startedAt: at(40), endedAt: at(42), workedMs: 2000 };
	s.patch(1200, { turns: [t2], rows: [] }, 'session.queue');
	return { name: 'codex-unconfirmed', addr, open, script: s.lines };
}

/** Turn i (1-based) of the synthetic 500-turn session. */
export function longTurn(i: number): Turn {
	const md = i % 7 === 0
		? `## Step ${i}\n\nA table:\n\n| file | lines |\n|---|---|\n| a.ts | ${i} |\n| b.ts | ${i * 2} |\n\n\`\`\`ts\nexport const n = ${i};\n\`\`\``
		: `Done with step ${i}. Changed ${i % 5} files.`;
	return {
		...doneTurn(i, `u-long-${String(i).padStart(3, '0')}`, `Step ${i}: continue`, md, i * 100),
		...(i % 7 === 0 ? {} : {}),
	};
}
export const LONG_TURNS = 500;

function long500(): SessionCase {
	const key = 'claude:00000000-0000-4000-8000-000000000500';
	const turns = Array.from({ length: 20 }, (_, n) => longTurn(LONG_TURNS - 19 + n));
	return { name: 'long-500', addr: 't4', open: snapshot({ sessionKey: key, addr: 't4', agent: 'claude-code', rev: 500, info: claudeInfo('Long session'), turns, earlier: LONG_TURNS - 20, pending: null, rows: [] }), script: [] };
}

function oversized(): SessionCase {
	const key = 'claude:00000000-0000-4000-8000-00000000b16b';
	const longMd = Array.from({ length: 1200 }, (_, n) => `Line ${n}: ${'lorem ipsum dolor sit amet '.repeat(2)}`).join('\n');
	const t = cutText(longMd, WIRE_LIMITS.text);
	const out = tailBytes(Array.from({ length: 400 }, (_, n) => `ok ${n} test/case-${n}.test.ts`).join('\n'), WIRE_LIMITS.output);
	const raw = headBytes(JSON.stringify({ type: 'imageGeneration', data: 'x'.repeat(5000) }), WIRE_LIMITS.raw);
	const diff = headBytes(Array.from({ length: 3000 }, (_, n) => `+line ${n}`).join('\n'), WIRE_LIMITS.diff);
	const calls = Array.from({ length: WIRE_LIMITS.calls }, (_, n) => call(`tu-o${n}`, 'read', 'Read', `src/file-${n}.ts`, 'done'));
	calls[0] = { ...calls[0]!, kind: 'command', name: 'Bash', title: 'npm test', output: out.text, ...(out.cut ? { outputCut: out.cut } : {}), exitCode: 0 };
	calls[1] = { ...calls[1]!, kind: 'other', name: 'imageGeneration', title: 'imageGeneration', status: 'unknown', raw: raw.text };
	const group = tools(calls, 'settled', 60_000) as Extract<Item, { t: 'tools' }>;
	group.counts = { read: WIRE_LIMITS.calls - 2 + 250, command: 1, other: 1 };
	group.more = 250;
	const prompt = cutText('Please review '.repeat(3000), WIRE_LIMITS.text);
	// Two turns, each under the 96 KiB turn cap; the snapshot under 192 KiB.
	const turn1: Turn = {
		id: 'u-big-1', n: 1, prompt: { text: prompt.text, ...(prompt.cut ? { cut: prompt.cut } : {}) },
		items: [{ key: 'text:big', t: 'text', md: t.text, ...(t.cut ? { cut: t.cut } : {}) }],
		live: false, outcome: 'completed', startedAt: at(0), endedAt: at(60), workedMs: 60_000,
	};
	const turn2: Turn = {
		id: 'u-big-2', n: 2, prompt: { text: 'Now the generated files' },
		items: [group, { key: 'diff:u-big-2', t: 'diff', unified: diff.text, ...(diff.cut ? { cut: diff.cut } : {}), files: ['big.txt'] }],
		live: false, outcome: 'completed', startedAt: at(100), endedAt: at(160), workedMs: 60_000,
	};
	return { name: 'oversized', addr: 't10', open: snapshot({ sessionKey: key, addr: 't10', agent: 'claude-code', rev: 1, info: claudeInfo('Oversized'), turns: [turn1, turn2], earlier: 0, pending: null, rows: [] }), script: [] };
}

export function sessionCases(): SessionCase[] {
	return [claudeWorking(), claudeQuestion(), claudeRotate(), codexApproval(), codexFirstMessage(), codexUnconfirmed(), long500(), oversized()];
}
