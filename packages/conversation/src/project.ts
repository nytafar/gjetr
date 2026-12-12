// project(): the draft → the wire's turns (design 05, 4.1 and 4.7). Pure. Grouping lives here once:
// a run of calls is one `tools` item keyed by its first call (U37, U42); anything visible ends the
// run, invisible entries do not (U38); escaped calls are their own items (U39). Then the cuts.
import { cutText, firstLine, headBytes, tailBytes, utf8Length, WIRE_LIMITS, type WireLimits } from './cuts.ts';
import type { Heading, Item, ItemOf, ToolCall, ToolKind, Turn } from './model.ts';
import type { ConversationState, DraftCall, DraftTurn, Entry } from './state.ts';

export interface ProjectOptions {
	limits?: WireLimits;
	/** The runtime's word on the newest turn: working (true), not (false), unknown (undefined: trust the source). */
	working?: boolean;
	/** The call the agent waits on (an approval): its group is `waiting`. */
	waitingCallId?: string | null;
}

function headings(md: string): Heading[] | undefined {
	const out: Heading[] = [];
	let fence = false;
	for (const line of md.split('\n')) {
		if (/^\s{0,3}(```|~~~)/.test(line)) fence = !fence;
		else if (!fence) {
			const m = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
			if (m) out.push({ level: m[1]!.length, text: m[2]! });
		}
	}
	return out.length ? out.slice(0, 100) : undefined;
}

function wireCall(c: DraftCall, turnLive: boolean, l: WireLimits): ToolCall {
	const status = !turnLive && !c.background && (c.status === 'running' || c.status === 'pending') ? 'unknown' : c.status;
	const out = c.output !== undefined ? tailBytes(c.output, l.output) : null;
	const raw = c.raw !== undefined ? headBytes(c.raw, l.raw) : null;
	return {
		id: c.id,
		kind: c.kind,
		name: c.name.slice(0, 200),
		title: firstLine(c.title, l.title),
		status,
		...(c.exitCode !== undefined ? { exitCode: c.exitCode } : {}),
		...(c.durationMs !== undefined ? { durationMs: Math.round(c.durationMs) } : {}),
		...(out ? { output: out.text, ...(out.cut ? { outputCut: out.cut } : {}) } : {}),
		...(raw ? { raw: raw.text } : {}),
		...(c.continues ? { continues: c.continues } : {}),
		...(c.subagent ? { subagent: c.subagent } : {}),
	};
}

const visible = (e: Entry): boolean => {
	if (e.t === 'text') return e.md.trim() !== '';
	if (e.t === 'thinking') return e.md !== null || e.seconds !== undefined;
	return true;
};

function entryItem(e: Exclude<Entry, { t: 'call' }>, l: WireLimits): Item {
	const key = `${e.t}:${e.id}`;
	switch (e.t) {
		case 'text': {
			const c = cutText(e.md, l.text);
			const h = headings(c.text);
			return { key, t: 'text', md: c.text, ...(c.cut ? { cut: c.cut } : {}), ...(e.phase ? { phase: e.phase } : {}), ...(h ? { headings: h } : {}) };
		}
		case 'thinking':
			return { key, t: 'thinking', md: e.md === null ? null : cutText(e.md, l.text).text, ...(e.seconds !== undefined ? { seconds: e.seconds } : {}) };
		case 'steer': {
			const c = cutText(e.text, l.text);
			return { key, t: 'steer', text: c.text, ...(c.cut ? { cut: c.cut } : {}), ...(e.spoken ? { spoken: true } : {}) };
		}
		case 'plan': {
			const c = cutText(e.md, l.text);
			return { key, t: 'plan', md: c.text, ...(c.cut ? { cut: c.cut } : {}), outcome: e.outcome, ...(e.feedback ? { feedback: e.feedback } : {}) };
		}
		case 'diff': {
			const c = headBytes(e.unified, l.diff);
			return { key, t: 'diff', unified: c.text, ...(c.cut ? { cut: c.cut } : {}), files: e.files.slice(0, 200) };
		}
		case 'shell': {
			const out = headBytes(e.stdout ?? '', l.diff);
			const err = headBytes(e.stderr, Math.max(0, l.diff - utf8Length(out.text)));
			const omitted = (out.cut?.omitted ?? 0) + (err.cut?.omitted ?? 0);
			return { key, t: 'shell', command: e.command, stdout: e.stdout === null ? null : out.text, stderr: err.text, ...(omitted ? { cut: { omitted } } : {}) };
		}
		case 'notice':
			return { key, t: 'notice', text: e.text.slice(0, 4000), tone: e.tone, at: e.at };
		case 'compaction':
			return {
				key, t: 'compaction', md: e.md === null ? null : cutText(e.md, l.text).text,
				...(e.trigger ? { trigger: e.trigger } : {}), ...(e.preTokens !== undefined ? { preTokens: e.preTokens } : {}), ...(e.postTokens !== undefined ? { postTokens: e.postTokens } : {}),
			};
		case 'change':
			return { key, t: 'change', path: e.path, op: e.op, ...(e.added !== undefined ? { added: e.added } : {}), ...(e.removed !== undefined ? { removed: e.removed } : {}), status: e.status };
		case 'sources':
			return { key, t: 'sources', ...(e.query ? { query: e.query } : {}), links: e.links.slice(0, 20) };
		case 'todo':
			return { key, t: 'todo', ...(e.explanation ? { explanation: e.explanation } : {}), items: e.items.slice(0, 100) };
		case 'asked':
			return { key, t: 'asked', dismissed: e.dismissed, questions: e.questions };
		case 'image':
			return { key, t: 'image', mediaType: e.mediaType, ref: e.ref };
	}
}

function group(calls: DraftCall[], turnLive: boolean, waitingCallId: string | null | undefined, l: WireLimits): ItemOf<'tools'> {
	const wire = calls.map((c) => wireCall(c, turnLive, l));
	const counts: Partial<Record<ToolKind, number>> = {};
	for (const c of wire) counts[c.kind] = (counts[c.kind] ?? 0) + 1;
	const failed = wire.filter((c) => c.status === 'error').length;
	const waiting = waitingCallId ? wire.some((c) => c.id === waitingCallId) : false;
	const running = wire.some((c) => c.status === 'running' || c.status === 'pending');
	const starts = calls.map((c) => c.startMs).filter((x): x is number => x !== undefined);
	const ends = calls.map((c) => c.endMs).filter((x): x is number => x !== undefined);
	const durationMs = !running && starts.length && ends.length ? Math.max(...ends) - Math.min(...starts) : undefined;
	const shown = wire.slice(0, l.calls);
	return {
		key: `g:${calls[0]!.id}`,
		t: 'tools',
		state: waiting ? 'waiting' : running ? 'running' : 'settled',
		counts,
		failed,
		...(durationMs !== undefined && durationMs >= 0 ? { durationMs: Math.round(durationMs) } : {}),
		calls: shown,
		...(wire.length > shown.length ? { more: wire.length - shown.length } : {}),
	};
}

/** Trims a turn to the turn cap: outputs of the oldest calls first, then texts from the oldest. */
function capTurn(t: Turn, l: WireLimits): Turn {
	let size = utf8Length(JSON.stringify(t));
	if (size <= l.turn) return t;
	const items = t.items.map((i) => structuredClone(i));
	for (const i of items) {
		if (size <= l.turn) break;
		if (i.t !== 'tools') continue;
		for (const c of i.calls) {
			if (c.output === undefined) continue;
			const omitted = c.output.length + (c.outputCut?.omitted ?? 0);
			delete c.output;
			c.outputCut = { omitted: Math.max(1, omitted) };
			size = utf8Length(JSON.stringify({ ...t, items }));
			if (size <= l.turn) break;
		}
	}
	for (const i of items) {
		if (size <= l.turn) break;
		if (i.t === 'text' || i.t === 'plan') {
			const keep = Math.max(200, i.md.length - (size - l.turn) - 64);
			const c = cutText(i.md, keep);
			if (c.cut) {
				i.md = c.text;
				i.cut = { omitted: c.cut.omitted + (i.cut?.omitted ?? 0) };
			}
		} else if (i.t === 'diff' || i.t === 'shell') {
			const field = i.t === 'diff' ? 'unified' : 'stdout';
			const v = (i as Record<string, unknown>)[field];
			if (typeof v === 'string') {
				const c = headBytes(v, Math.max(512, utf8Length(v) - (size - l.turn) - 64));
				(i as Record<string, unknown>)[field] = c.text;
				if (c.cut) i.cut = { omitted: c.cut.omitted + (i.cut?.omitted ?? 0) };
			}
		}
		size = utf8Length(JSON.stringify({ ...t, items }));
	}
	return { ...t, items };
}

export function projectTurn(d: DraftTurn, n: number, opts: ProjectOptions & { newest: boolean } = { newest: false }): Turn {
	const l = opts.limits ?? WIRE_LIMITS;
	// The runtime can end a turn the source has not ended (Claude writes no lifecycle), never revive one.
	const live = d.live && (opts.newest ? (opts.working ?? true) : true);
	const items: Item[] = [];
	let run: DraftCall[] = [];
	const close = () => {
		if (run.length) items.push(group(run, live, opts.waitingCallId, l));
		run = [];
	};
	for (const e of d.entries) {
		if (e.t === 'call') {
			run.push(e.call);
			continue;
		}
		if (!visible(e)) continue;
		close();
		items.push(entryItem(e, l));
	}
	close();
	const p = d.prompt ? cutText(d.prompt.text, l.text) : null;
	const turn: Turn = {
		id: d.id,
		n,
		prompt: d.prompt && p ? { ...d.prompt, text: p.text, ...(p.cut ? { cut: p.cut } : {}) } : null,
		items,
		live,
		...(d.outcome ? { outcome: d.outcome } : {}),
		...(d.startedAt ? { startedAt: d.startedAt } : {}),
		...(d.endedAt ? { endedAt: d.endedAt } : {}),
		...(d.workedMs !== undefined ? { workedMs: Math.round(d.workedMs) } : {}),
		...(d.waitedMs !== undefined ? { waitedMs: Math.round(d.waitedMs) } : {}),
	};
	const bg = d.entries.filter((e) => e.t === 'call' && e.call.background && e.call.status === 'running').length;
	if (bg) turn.backgroundRunning = bg;
	return capTurn(turn, l);
}

/** The wire turns for these ids (in the state's order), numbered from the first turn the state knows. */
export function project(state: ConversationState, ids: readonly string[] | 'all', opts: ProjectOptions = {}): Turn[] {
	const want = ids === 'all' ? null : new Set(ids);
	const out: Turn[] = [];
	const base = state.earlierIds.length;
	const last = state.turns.length - 1;
	state.turns.forEach((d, i) => {
		if (want && !want.has(d.id)) return;
		out.push(projectTurn(d, base + i + 1, { ...opts, newest: i === last }));
	});
	return out;
}
