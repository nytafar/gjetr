// The plugin's Claude parser run the way a server would (issue #25): tail first from the middle of the
// file, as LocalTranscriptSource opens it (startNearEnd: the last line start at or before 256 KiB from the
// end), then earlier pages. Prints numbers and rule signatures only, never content.
//
//   node scripts/reducer-compare/run.mjs server [--page 100] [--cuts 8|all] [--scan] <transcript.jsonl>...
//
// Without paths it runs over the Claude fixtures. --scan only counts turns per file (to find long ones).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudeParser, type TranscriptState } from '@plugin/agents/claude/transcript';
import { DEFAULT_PAGE, turnWindow, type Turn as PluginTurn } from '@plugin/native/conversation';
/** native/transcriptSource.ts NEAR_END_BYTES (importing it pulls in obsidian through nodeOnDemand). */
const NEAR_END_BYTES = 256 * 1024;
import { projectPluginTurns } from './project-plugin.ts';
import { diffTurns } from './diff.ts';

declare const ROOT: string;
const args = process.argv.slice(2);
let page = DEFAULT_PAGE.turns;
let cuts = 8;
let everyLine = false;
let scan = false;
const files: string[] = [];
for (let i = 0; i < args.length; i++) {
	const a = args[i]!;
	if (a === '--page') page = Number(args[++i]);
	else if (a === '--cuts') {
		const v = args[++i]!;
		if (v === 'all') everyLine = true;
		else cuts = Number(v);
	}
	else if (a === '--scan') scan = true;
	else if (a.startsWith('@')) files.push(...readFileSync(a.slice(1), 'utf8').split('\n').filter(Boolean));
	else files.push(a);
}
const real = files.length > 0;
if (!real) {
	const dir = join(ROOT, 'fixtures/conversation/claude');
	for (const c of readdirSync(dir).sort()) files.push(join(dir, c, 'transcript.jsonl'));
}

const gc = (globalThis as { gc?: () => void }).gc;
const heapMb = () => {
	gc?.();
	return Math.round(process.memoryUsage().heapUsed / 1048576);
};
const ms = (t: number) => Math.round(performance.now() - t);

/** The file's non-blank lines (what a source delivers) with the byte offset each starts at. */
function readLines(path: string): { lines: string[]; starts: number[]; size: number } {
	const buf = readFileSync(path);
	const lines: string[] = [];
	const starts: number[] = [];
	let at = 0;
	while (at < buf.length) {
		let end = buf.indexOf(0x0a, at);
		if (end === -1) end = buf.length;
		const line = buf.subarray(at, end).toString('utf8');
		if (line.trim()) {
			lines.push(line);
			starts.push(at);
		}
		at = end + 1;
	}
	return { lines, starts, size: buf.length };
}

function fold(lines: readonly string[], window?: { pages: number; unread?: boolean }): { state: TranscriptState; ms: number; error?: string } {
	const state = claudeParser.empty();
	if (window) {
		state.window = turnWindow(window.pages, { turns: page, bytes: DEFAULT_PAGE.bytes });
		if (window.unread) state.window.unread = true;
	}
	const t = performance.now();
	try {
		claudeParser.reduce(state, lines as string[]);
	} catch (e) {
		return { state, ms: ms(t), error: `${(e as Error).name} at ${((e as Error).stack ?? '').split('\n')[1]?.trim()}` };
	}
	return { state, ms: ms(t) };
}

const same = (a: PluginTurn, b: PluginTurn) => JSON.stringify(a) === JSON.stringify(b);

/** Compares turns read from a cut with the full read: identity, content, and the v1 differences by signature. */
function compareCut(full: readonly PluginTurn[], cut: readonly PluginTurn[]) {
	const at = new Map(full.map((t, i) => [t.id, i] as const));
	const firstHeld = cut.findIndex((t) => at.has(t.id));
	let from = firstHeld >= 0 ? at.get(cut[firstHeld]!.id)! : full.length;
	if (firstHeld > 0) from = Math.max(0, from - firstHeld);
	const slice = full.slice(from);
	let sameId = 0;
	let sameContent = 0;
	let orderOk = true;
	let last = -1;
	for (const t of cut) {
		const i = at.get(t.id);
		if (i === undefined) continue;
		sameId++;
		if (same(full[i]!, t)) sameContent++;
		if (i < last) orderOk = false;
		last = i;
	}
	const fp = projectPluginTurns(slice, 'claude-code');
	const cp = projectPluginTurns(cut, 'claude-code');
	const sigs: Record<string, number> = {};
	for (const d of diffTurns(fp, cp).diffs) {
		const sig = d.sig.replaceAll('gjetr-live', 'full').replaceAll('plugin', 'cut');
		sigs[sig] = (sigs[sig] ?? 0) + 1;
	}
	return { cutTurns: cut.length, notInFull: cut.length - sameId, sameId, sameContent, orderOk, sigs };
}

type Json = Record<string, unknown>;
/** What lies between a cut and the first prompt after it, by kind: what a straddling turn is made of. */
function straddle(lines: readonly string[], cutIdx: number, parsed: Array<Json | null>, toolUseAt: Map<string, number>, msgFirstAt: Map<string, number>): Record<string, number> {
	const out: Record<string, number> = {};
	const add = (k: string) => (out[k] = (out[k] ?? 0) + 1);
	for (let i = cutIdx; i < lines.length; i++) {
		const j = parsed[i];
		if (!j) continue;
		const msg = (j.message ?? {}) as Json;
		const content = msg.content;
		const isPrompt = j.type === 'user' && j.isMeta !== true && j.isSidechain !== true && j.isCompactSummary !== true && (typeof content === 'string' ? !/^\s*<(task-notification|local-command|bash-stdout)/.test(content) : Array.isArray(content) && !content.some((b) => (b as Json)?.type === 'tool_result'));
		if (isPrompt && i > cutIdx) break;
		if (j.isSidechain === true) add('sidechain line');
		if (j.isCompactSummary === true) add('compaction summary');
		if (j.type === 'system' && j.subtype === 'compact_boundary') add('compact boundary');
		if (j.type === 'queue-operation') add('queue operation');
		if (j.type === 'assistant') {
			const id = typeof msg.id === 'string' ? msg.id : '';
			if (id && (msgFirstAt.get(id) ?? i) < cutIdx) add('assistant message begun before the cut');
			else add('assistant line');
		}
		if (Array.isArray(content)) for (const b of content as Json[]) {
			if (b?.type !== 'tool_result') continue;
			const at = toolUseAt.get(String(b.tool_use_id));
			add(at !== undefined && at < cutIdx ? 'tool_result for a call before the cut' : 'tool_result');
		}
	}
	return out;
}

const results: unknown[] = [];
files.forEach((path, n) => {
	const label = real ? `#${n + 1}` : path.split('/').at(-2)!;
	const tRead = performance.now();
	const { lines, starts, size } = readLines(path);
	const readMs = ms(tRead);
	if (scan) {
		const f = fold(lines);
		console.log(`${label}\t${size}\t${f.state.turns.length} turns\t${f.ms} ms${f.error ? `\tthrew ${f.error}` : ''}`);
		return;
	}
	const heap0 = heapMb();
	const full = fold(lines);
	const heapFull = heapMb() - heap0;
	const F = full.state.turns;
	const parsed = lines.map((l) => {
		try {
			return JSON.parse(l) as Json;
		} catch {
			return null;
		}
	});
	const toolUseAt = new Map<string, number>();
	const msgFirstAt = new Map<string, number>();
	parsed.forEach((j, i) => {
		if (j?.type !== 'assistant') return;
		const msg = (j.message ?? {}) as Json;
		if (typeof msg.id === 'string' && !msgFirstAt.has(msg.id)) msgFirstAt.set(msg.id, i);
		if (Array.isArray(msg.content)) for (const b of msg.content as Json[]) if (b?.type === 'tool_use') toolUseAt.set(String(b.id), i);
	});
	const lineAt = (byte: number) => {
		let i = starts.findIndex((s) => s >= byte);
		if (i < 0) i = lines.length;
		return i;
	};
	// 1. Tail first, as LocalTranscriptSource: the last line start at or before NEAR_END_BYTES from the end.
	// skipToEnd (transcriptSource.ts:372-393): the last line start at or before the mark.
	let tailIdx = 0;
	if (size > NEAR_END_BYTES) for (let i = 0; i < starts.length && starts[i]! <= size - NEAR_END_BYTES; i++) tailIdx = i;
	const tail = fold(lines.slice(tailIdx), { pages: 1, unread: tailIdx > 0 });
	const tailCmp = compareCut(F, tail.state.turns);
	// 2. The plugin's own paging: every "load earlier" reads the file again from line 1 into k pages.
	const pagesRun: unknown[] = [];
	// finishEarlier (transcriptConversation.ts:688-693): a load that holds no more turns than before, on a
	// state that was a page (not the tail-first one), reads everything instead (pages = Infinity).
	let prevHeld = -1;
	for (let k = 1; k <= 1000; k++) {
		let r = fold(lines, { pages: k });
		if (k > 1 && r.state.turns.length <= prevHeld) {
			const all = fold(lines, { pages: Number.POSITIVE_INFINITY });
			pagesRun.push({ pages: Number.isFinite(k) ? k : 'Infinity', ms: r.ms, held: r.state.turns.length, note: 'held no more: read again with pages = Infinity' });
			r = all;
			k = Number.POSITIVE_INFINITY;
		}
		prevHeld = r.state.turns.length;
		const held = r.state.turns;
		const tailOfFull = F.slice(F.length - held.length);
		const ok = held.length === tailOfFull.length && held.every((t, i) => same(t, tailOfFull[i]!));
		pagesRun.push({ pages: Number.isFinite(k) ? k : 'Infinity', ms: r.ms, held: held.length, earlier: r.state.window?.earlier.length ?? 0, bytesHeld: r.state.window?.held, equalsFullTail: ok, ...(r.error ? { error: r.error } : {}) });
		if (!r.state.window?.earlier.length || r.error || !Number.isFinite(k)) break;
	}
	const bytesBound = (pagesRun[0] as { held: number }).held < Math.min(page, F.length);
	// 3. Hypothetical: re-reduce from an earlier prompt line, one page more each time. The boundaries are taken
	// from the full read's turn ids; a scan that finds them without reducing is not built or tested here.
	const boundary: unknown[] = [];
	const lineOfTurn = new Map<string, number>();
	parsed.forEach((j, i) => {
		if (typeof j?.uuid === 'string' && !lineOfTurn.has(j.uuid)) lineOfTurn.set(j.uuid, i);
	});
	for (let k = 1; F.length - k * page > 0; k++) {
		const t = F[F.length - k * page]!;
		const idx = lineOfTurn.get(t.id);
		if (idx === undefined) {
			boundary.push({ pages: k, error: 'turn id is no line uuid' });
			continue;
		}
		const r = fold(lines.slice(idx));
		boundary.push({ pages: k, fromLine: idx, ms: r.ms, ...compareCut(F, r.state.turns), ...(r.error ? { error: r.error } : {}) });
	}
	// 4. Cuts anywhere (line starts at evenly spaced bytes), to see what a straddling turn does.
	const anywhere: unknown[] = [];
	const nCuts = everyLine ? lines.length - 1 : cuts;
	for (let c = 1; c <= nCuts; c++) {
		const idx = everyLine ? c : lineAt(Math.floor((size * c) / (cuts + 1)));
		if (idx <= 0 || idx >= lines.length) continue;
		const r = fold(lines.slice(idx));
		anywhere.push({ at: everyLine ? `line ${idx + 1}` : `${c}/${cuts + 1}`, ms: r.ms, straddle: straddle(lines, idx, parsed, toolUseAt, msgFirstAt), ...compareCut(F, r.state.turns), ...(r.error ? { error: r.error } : {}) });
	}
	const res = {
		file: label, bytes: size, lines: lines.length, turns: F.length, readMs, fullMs: full.ms, fullHeapMb: heapFull, ...(full.error ? { fullError: full.error } : {}),
		tail: { fromLine: tailIdx, ms: tail.ms, held: tail.state.turns.length, straddle: straddle(lines, tailIdx, parsed, toolUseAt, msgFirstAt), ...tailCmp, ...(tail.error ? { error: tail.error } : {}) },
		pages: pagesRun, bytesBoundHeld: bytesBound, boundary, anywhere,
	};
	results.push(res);
	console.log(JSON.stringify(res));
});
