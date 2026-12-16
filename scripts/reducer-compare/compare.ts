// Runs the plugin's reducers and packages/conversation's over the same inputs and lists every
// difference in their v1 turns, by rule signature (issue #25). Fixtures only by default.
//
//   node scripts/reducer-compare/run.mjs compare [--claude <file.jsonl>...] [--codex <messages.jsonl>...] [--out <dir>]
//
// Paths after --claude / --codex are real inputs (read-only): only signatures and counts are printed or
// written for them, never content. The fixtures' differences keep one example each in the JSON output.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeParser } from '@plugin/agents/claude/transcript';
import { emptyThread, reduceEarlier, reduceEvent, reduceSnapshot, type ThreadState } from '@plugin/codex/threadReducer';
import { eventThreadId, parseNotification, parseThreadResult, parseThreadResumeResult, type CodexEvent, type WireTurn } from '@plugin/codex/wire';
import type { RecordedLine } from '@plugin-tests/fixtures/codexRecording';
import { golden, claudeState, codexState } from '@repo/packages/conversation/test/golden.ts';
import { eventsFromRecording } from '@repo/packages/conversation/src/codex.ts';
import { project } from '@repo/packages/conversation/src/project.ts';
import { WIRE_LIMITS } from '@repo/packages/conversation/src/cuts.ts';
import { Turn as TurnSchema, type Turn } from '@repo/packages/conversation/src/model.ts';
import { pluginTurn } from '@repo/apps/ui/src/native/adapter.ts';
import { projectPluginTurns, type Agent } from './project-plugin.ts';
import { diffTurns, type Difference } from './diff.ts';

declare const ROOT: string;
const root = ROOT;
const PLUGIN = join(root, 'vendor/obsidian-herdr');

interface Input {
	label: string;
	agent: Agent;
	path: string;
	real: boolean;
	/** gjetr-live fixture dir with a turns.json golden. */
	goldenDir?: string;
}

const args = process.argv.slice(2);
const real: { claude: string[]; codex: string[] } = { claude: [], codex: [] };
let outDir = join(tmpdir(), 'reducer-compare');
const dump: string[] = [];
let noCap = false;
for (let i = 0, mode: 'claude' | 'codex' | null = null; i < args.length; i++) {
	const a = args[i]!;
	if (a === '--claude' || a === '--codex') mode = a === '--claude' ? 'claude' : 'codex';
	else if (a === '--out') outDir = args[++i]!;
	else if (a === '--dump') dump.push(args[++i]!);
	else if (a === '--no-cap') noCap = true;
	else if (mode) {
		if (a.startsWith('@')) real[mode].push(...readFileSync(a.slice(1), 'utf8').split('\n').filter(Boolean));
		else real[mode].push(a);
	}
}

const ls = (d: string) => (existsSync(d) ? readdirSync(d).sort() : []);
const inputs: Input[] = [];
const skipped: Array<{ label: string; why: string }> = [];
for (const c of ls(join(root, 'fixtures/conversation/claude'))) {
	const dir = join(root, 'fixtures/conversation/claude', c);
	inputs.push({ label: `claude/${c}`, agent: 'claude-code', path: join(dir, 'transcript.jsonl'), real: false, ...(existsSync(join(dir, 'turns.json')) ? { goldenDir: dir } : {}) });
}
for (const f of ls(join(PLUGIN, 'tests/fixtures/transcripts'))) {
	if (f.endsWith('.jsonl')) inputs.push({ label: `plugin transcripts/${f}`, agent: 'claude-code', path: join(PLUGIN, 'tests/fixtures/transcripts', f), real: false });
	else skipped.push({ label: `plugin transcripts/${f}`, why: 'not a transcript (subagent test metadata)' });
}
for (const c of ls(join(root, 'fixtures/conversation/codex'))) {
	const dir = join(root, 'fixtures/conversation/codex', c);
	inputs.push({ label: `codex/${c}`, agent: 'codex', path: join(dir, 'messages.jsonl'), real: false, ...(existsSync(join(dir, 'turns.json')) ? { goldenDir: dir } : {}) });
}
for (const f of ls(join(root, 'fixtures/codex-0.174'))) inputs.push({ label: `codex-0.174/${f}`, agent: 'codex', path: join(root, 'fixtures/codex-0.174', f), real: false });
const appServer = join(PLUGIN, 'tests/fixtures/codex-app-server');
const walk = (d: string, rel: string): void => {
	for (const n of ls(d)) {
		const p = join(d, n);
		if (statSync(p).isDirectory()) walk(p, `${rel}${n}/`);
		else if (n === 'messages.jsonl') inputs.push({ label: `plugin codex-app-server/${rel}${n}`, agent: 'codex', path: p, real: false });
	}
};
walk(appServer, '');
if (!ls(join(appServer, 'lease')).includes('messages.jsonl')) skipped.push({ label: 'plugin codex-app-server/lease', why: 'has only run.log, no messages' });
for (const f of ls(join(PLUGIN, 'tests/fixtures/codex'))) {
	const first = JSON.parse(readFileSync(join(PLUGIN, 'tests/fixtures/codex', f), 'utf8').split('\n')[0] ?? '{}') as Record<string, unknown>;
	skipped.push({ label: `plugin codex/${f}`, why: `not an App Server recording (first line keys: ${Object.keys(first).slice(0, 4).join(', ')}); neither reducer reads it` });
}
real.claude.forEach((p, i) => inputs.push({ label: `real claude #${i + 1}`, agent: 'claude-code', path: p, real: true }));
real.codex.forEach((p, i) => inputs.push({ label: `real codex #${i + 1}`, agent: 'codex', path: p, real: true }));

/** --no-cap: lift v1's whole-turn cap on both sides, to tell cap effects from reducer differences. */
const limits = () => (noCap ? { limits: { ...WIRE_LIMITS, turn: Number.POSITIVE_INFINITY } } : {});
const lines = (p: string) => readFileSync(p, 'utf8').split('\n').filter((l) => l.trim());

function gjetrTurns(input: Input): Turn[] {
	const l = lines(input.path);
	if (input.agent === 'claude-code') return project(claudeState(l), 'all', limits());
	return project(codexState(eventsFromRecording(l.map((x) => JSON.parse(x)))), 'all', limits());
}

/**
 * The plugin's Codex reducer fed a recording in file order, as gjetr-live's eventsFromRecording is: per
 * connection (epoch), its thread/resume or thread/start answer is a snapshot (reduceSnapshot, with what
 * came before it on that connection right after, as tests/fixtures/codexThread.ts recordedEpoch does),
 * a thread/read with turns an earlier page (reduceEarlier), and its notifications about that thread
 * events (reduceEvent). Server requests are not the reducer's (the plugin's link holds them).
 */
export function pluginCodexState(l: readonly string[]): ThreadState {
	const state = emptyThread();
	const conns = new Map<string, { asked: Map<unknown, { method: string; turns: boolean }>; threadId: string | null; before: CodexEvent[] }>();
	for (const raw of l) {
		const line = JSON.parse(raw) as RecordedLine & { epoch?: number; client?: string };
		const epoch = line.epoch ?? 1;
		const key = `${line.client ?? ''}:${epoch}`;
		let c = conns.get(key);
		if (!c) conns.set(key, (c = { asked: new Map(), threadId: null, before: [] }));
		const msg = line.msg;
		if (line.dir === 'out') {
			if (typeof msg.method === 'string' && msg.id !== undefined) c.asked.set(msg.id, { method: msg.method, turns: (msg.params as { includeTurns?: boolean } | undefined)?.includeTurns === true });
			continue;
		}
		if (line.dir !== 'in') continue;
		if (msg.method === undefined && msg.id !== undefined) {
			const asked = c.asked.get(msg.id);
			const result = (msg as { result?: unknown }).result;
			if (!asked || result === undefined || result === null) continue;
			if (c.threadId === null && (asked.method === 'thread/resume' || asked.method === 'thread/start')) {
				let turns: WireTurn[] = [];
				if (asked.method === 'thread/resume') {
					const r = parseThreadResumeResult(result);
					c.threadId = r.thread.id;
					turns = r.page ? [...r.page.turns].reverse() : r.thread.turns;
				} else c.threadId = parseThreadResult(result, 'thread/start').id;
				reduceSnapshot(state, epoch, turns);
				for (const ev of c.before) if (ev.type === 'threadStarted' || eventThreadId(ev) === c.threadId) reduceEvent(state, epoch, ev);
				c.before = [];
			} else if (c.threadId !== null && asked.method === 'thread/read' && asked.turns) {
				reduceEarlier(state, parseThreadResult(result, 'thread/read').turns);
			}
			continue;
		}
		if (typeof msg.method !== 'string' || msg.id !== undefined) continue;
		const ev = parseNotification(msg.method, msg.params);
		if (!ev) continue;
		if (c.threadId === null) c.before.push(ev);
		else if (ev.type === 'threadStarted' || eventThreadId(ev) === c.threadId) reduceEvent(state, epoch, ev);
	}
	return state;
}

function pluginTurns(input: Input): Turn[] {
	const l = lines(input.path);
	if (input.agent === 'claude-code') {
		const s = claudeParser.empty();
		claudeParser.reduce(s, l);
		return projectPluginTurns(s.turns, 'claude-code', limits());
	}
	return projectPluginTurns(pluginCodexState(l).turns, 'codex', limits());
}

/**
 * Each signature's row in the report (findings/reducer-comparison.md). P: a key the projection invents;
 * CAP: v1's whole-turn cap landing differently on turns of different size. A signature with no row is
 * printed as UNMAPPED: a difference the report does not list yet.
 */
const ROWS: Array<[Agent, RegExp, string]> = [
	['claude-code', /key differs/, 'P'],
	['claude-code', /^turn\.(live|outcome: present→absent \(completed\)|workedMs|waitedMs)/, 'C1'],
	['claude-code', /^turn\.outcome: present→absent \(aborted\)/, 'C2'],
	['claude-code', /^turn\.endedAt/, 'C3'],
	['claude-code', /^turn\.prompt\.mode/, 'C4'],
	['claude-code', /durationMs/, 'C5'],
	['claude-code', /^item\.change\.status: declined→error/, 'C6'],
	['claude-code', /^(item only in plugin: text|item only in gjetr-live: notice\/warn)/, 'C7'],
	['claude-code', /^item only in gjetr-live: notice\/recap/, 'C8'],
	['claude-code', /^item\.compaction\.(trigger|preTokens|postTokens)/, 'C9'],
	['claude-code', /^item\.compaction\.md: whitespace/, 'C10'],
	['claude-code', /^(turn\.prompt\.text|item\.steer\.text): gjetr-live (contains|longer)/, 'C11'],
	['claude-code', /^item only in plugin: image/, 'C12'],
	['claude-code', /^turn only in gjetr-live \(prompt set\)/, 'C13'],
	['claude-code', /^turn only in plugin/, 'C14'],
	['claude-code', /^(call\[\w+\]\.(kind|title)|tools\.counts|call\[(agent|search)\]\.(output|outputCut))/, 'C15'],
	['claude-code', /^turn\.id differs \(prompt null\/null\)/, 'C16'],
	['claude-code', /^(schema: gjetr-live turn fails v1 at id|turn\.id differs \(prompt set\/null\)|turn\.prompt: set→null)/, 'C17'],
	['claude-code', /^item\.plan\.feedback/, 'C18'],
	['claude-code', /^call\[command\]\.exitCode/, 'C22'],
	['claude-code', /^item\.image\.ref/, 'C23'],
	['claude-code', /^(call\[command\]\.(output|outputCut)|item\.text\.(cut|md: plugin longer))/, 'CAP'],
	['codex', /key differs/, 'P'],
	['codex', /startedAt|endedAt|workedMs|durationMs|^item\.notice\.at/, 'X1'],
	['codex', /^(turn\.prompt\.spoken|turn\.prompt\.text: plugin contains)/, 'X2'],
	['codex', /^item\.text\.phase/, 'X3'],
	['codex', /^turn only in gjetr-live/, 'X4'],
	['codex', /^item only in gjetr-live: text/, 'X5'],
	['codex', /^item\.notice\.text/, 'X6'],
	['codex', /^item\.text\.md: gjetr-live longer/, 'X7'],
	['codex', /status: pending→running/, 'X8'],
	['codex', /^turn\.prompt: set→null/, 'X9'],
	['codex', /^items: order differs/, 'X10'],
];
const rowOf = (agent: Agent, sig: string) => ROWS.find(([a, re]) => a === agent && re.test(sig))?.[2] ?? 'UNMAPPED';

interface Agg {
	sig: string;
	agent: Agent;
	count: number;
	inputs: Set<string>;
	example?: { input: string; turn: number; gjetrLive?: unknown; plugin?: unknown };
}
const clip = (v: unknown) => {
	const s = JSON.stringify(v);
	return s === undefined ? undefined : s.length > 300 ? `${s.slice(0, 300)}…` : s;
};
function aggregate(map: Map<string, Agg>, agent: Agent, input: Input, diffs: Difference[]): void {
	for (const d of diffs) {
		const key = `${agent} ${d.sig}`;
		let a = map.get(key);
		if (!a) map.set(key, (a = { sig: d.sig, agent, count: 0, inputs: new Set() }));
		a.count++;
		a.inputs.add(input.label);
		if (!a.example && !input.real) a.example = { input: input.label, turn: d.turn, gjetrLive: clip(d.a), plugin: clip(d.b) };
	}
}

const results = new Map<string, Agg>();
const roundtrip = new Map<string, Agg>();
const manifest: Array<{ label: string; agent: Agent; gjetrTurns?: number; pluginTurns?: number; matched?: number; diffs?: number; golden?: string; error?: string }> = [];
for (const input of inputs) {
	const row: (typeof manifest)[number] = { label: input.label, agent: input.agent };
	manifest.push(row);
	let a: Turn[] | null = null;
	let b: Turn[] | null = null;
	try {
		a = gjetrTurns(input);
	} catch (e) {
		row.error = `gjetr-live threw: ${input.real ? (e as Error).name : String(e)}`;
	}
	try {
		b = pluginTurns(input);
	} catch (e) {
		row.error = `${row.error ? `${row.error}; ` : ''}plugin threw: ${input.real ? `${(e as Error).name} at ${((e as Error).stack ?? '').split('\n')[1]?.trim()}` : String(e)}`;
	}
	if (!a || !b) continue;
	const diffs0: Difference[] = [];
	if (!input.real && dump.some((d) => input.label.includes(d))) {
		const sum = (t: Turn) => `${t.id.slice(0, 40)} n${t.n} live=${t.live} ${t.outcome ?? '-'} prompt=${JSON.stringify(t.prompt?.text.slice(0, 40) ?? null)} [${t.items.map((i) => (i.t === 'tools' ? `tools(${i.calls.map((c) => c.id).join(',')})` : i.key)).join(' ')}]`;
		console.log(`--- ${input.label} gjetr-live`);
		for (const t of a) console.log('  ' + sum(t));
		console.log(`--- ${input.label} plugin`);
		for (const t of b) console.log('  ' + sum(t));
	}
	// Both sides against the wire schema: a turn the phone would refuse.
	for (const [side, turns] of [['gjetr-live', a], ['plugin', b]] as const) {
		for (const t of turns) {
			const r = TurnSchema.safeParse(t);
			if (!r.success) for (const issue of r.error.issues) diffs0.push({ sig: `schema: ${side} turn fails v1 at ${issue.path.map((x) => (typeof x === 'number' ? '#' : String(x))).join('.')} (${issue.code})`, turn: t.n });
		}
	}
	const { diffs, matched } = diffTurns(a, b);
	diffs.push(...diffs0);
	Object.assign(row, { gjetrTurns: a.length, pluginTurns: b.length, matched, diffs: diffs.length });
	aggregate(results, input.agent, input, diffs);
	if (input.goldenDir) {
		const agent = input.agent === 'claude-code' ? 'claude' : 'codex';
		const want = JSON.parse(readFileSync(join(input.goldenDir, 'turns.json'), 'utf8')) as { turns: Turn[] };
		row.golden = JSON.stringify(golden(agent, input.goldenDir)) === JSON.stringify(want) ? 'reproduced' : 'MISMATCH';
		// The projection's own loss: v1 → plugin (adapter.ts) → v1 (project-plugin.ts).
		const back = projectPluginTurns(want.turns.map((t) => pluginTurn(t, input.agent)), input.agent);
		aggregate(roundtrip, input.agent, input, diffTurns(want.turns, back).diffs);
	}
}

const table = (m: Map<string, Agg>) =>
	[...m.values()].sort((x, y) => x.agent.localeCompare(y.agent) || x.sig.localeCompare(y.sig)).map((a) => {
		const fx = [...a.inputs].filter((l) => !l.startsWith('real '));
		const rl = [...a.inputs].filter((l) => l.startsWith('real '));
		const of = a.agent === 'claude-code' ? real.claude.length : real.codex.length;
		return { row: rowOf(a.agent, a.sig), agent: a.agent, sig: a.sig, count: a.count, fixtures: fx, real: rl.length ? `${rl.length} of ${of}` : '', example: a.example };
	});
mkdirSync(outDir, { recursive: true });
const report = { manifest, skipped, differences: table(results), roundtrip: table(roundtrip) };
writeFileSync(join(outDir, 'comparison.json'), JSON.stringify(report, null, 2));
for (const r of manifest) console.log(`${r.error ? 'ERR ' : 'ran '} ${r.label}: gjetr-live ${r.gjetrTurns ?? '-'} turns, plugin ${r.pluginTurns ?? '-'}, matched ${r.matched ?? '-'}, ${r.diffs ?? '-'} diffs${r.golden ? `, golden ${r.golden}` : ''}${r.error ? ` — ${r.error}` : ''}`);
for (const s of skipped) console.log(`skip ${s.label}: ${s.why}`);
console.log('\n# differences');
for (const r of report.differences) console.log(`${r.row}\t${r.agent}\t${r.count}\t${r.sig}\t${r.fixtures.length} fixtures${r.real ? `\treal ${r.real}` : ''}`);
console.log('\n# projection round trip (goldens → adapter → projection)');
for (const r of report.roundtrip) console.log(`${r.agent}\t${r.count}\t${r.sig}\t${r.fixtures.length} fixtures`);
console.log(`\nwrote ${join(outDir, 'comparison.json')}`);

