// codexReducer: a managed Codex thread's App Server messages → the draft (design 05, 3.4, 5.2).
// Written new; the merge rule was learned from Gjetr Obsidian's thread reducer.
//
// - A snapshot (`thread/resume` or `thread/read` result) and completed items are the truth; deltas
//   are preview; nothing goes back (U58). A turn or item with an outcome never returns to running.
// - Input carries its connection (`epoch`) and server generation (`gen`). Anything from an older
//   epoch or generation than the newest snapshot changes nothing; requests from an older epoch are
//   dropped at a new snapshot (the server delivers what is still pending again, U70).
// - The first userMessage of a turn is its prompt, later ones are steers (U61). A realtime
//   delegation shows its spoken input, not the XML (U67).
import type { ToolKind, ToolStatus } from './model.ts';
import {
	addEntry, Changes, cloneBase, countRaw, emptyBase, keepTail, newTurn,
	type ConversationState, type DraftCall, type DraftTurn, type Entry,
} from './state.ts';
import type { ConversationReducer } from './claude.ts';

type Json = Record<string, unknown>;
const isRec = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One input: an App Server message with the connection it came on. */
export interface ThreadEvent {
	epoch: number;
	/** The server's generation (gjetr.codex.gen). */
	gen: number;
	/** snapshot: a thread/resume or thread/read result (or a thread/turns/list page as {page}); request: a server request; resolved: serverRequest/resolved. */
	kind: 'snapshot' | 'notification' | 'request' | 'resolved';
	msg: Json;
}

/** A server request the thread waits on. `key` is `<gen>:<rpc id>`. */
export interface CodexRequest {
	key: string;
	rpcId: string | number;
	method: string;
	params: Json;
	epoch: number;
	gen: number;
	turnId?: string;
	itemId?: string;
}

export interface CodexState extends ConversationState {
	codex: {
		epoch: number;
		gen: number;
		threadId: string | null;
		/** item id → its turn and entry (fileChange: the first change's entry). */
		items: Map<string, { turn: string; entries: string[] }>;
		/** Items with an outcome (U58). */
		final: Set<string>;
		requests: Map<string, CodexRequest>;
		/** clientIds of user messages seen: a row with our id has landed (U71). */
		landed: Set<string>;
		/** Older turns exist on the server (a page said nextCursor). */
		moreBefore: string | null;
		status: 'idle' | 'active' | 'unknown';
	};
}

export function emptyCodex(window?: number): CodexState {
	return {
		...emptyBase(window),
		codex: { epoch: 0, gen: 0, threadId: null, items: new Map(), final: new Set(), requests: new Map(), landed: new Set(), moreBefore: null, status: 'unknown' },
	};
}

const DELEGATION = /<realtime_delegation>[\s\S]*?<input>([\s\S]*?)<\/input>[\s\S]*?<\/realtime_delegation>/;

function userText(item: Json): { text: string; spoken: boolean; images: number } {
	const content = Array.isArray(item.content) ? item.content : [];
	const text = content.map((c) => (isRec(c) && c.type === 'text' ? str(c.text) : '')).filter(Boolean).join('\n');
	const images = content.filter((c) => isRec(c) && /image/i.test(str(c.type))).length;
	const d = DELEGATION.exec(text);
	return d ? { text: (d[1] ?? '').trim(), spoken: true, images } : { text, spoken: false, images };
}

const iso = (sec: unknown): string | undefined => {
	const n = num(sec);
	return n === undefined ? undefined : new Date(n * (n > 1e12 ? 1 : 1000)).toISOString();
};

function callStatus(v: unknown): ToolStatus {
	switch (v) {
		case 'inProgress': return 'running';
		case 'completed': return 'done';
		case 'failed': return 'error';
		case 'declined': return 'declined';
		default: return 'unknown';
	}
}

const TERMINAL: ReadonlySet<ToolStatus> = new Set(['done', 'error', 'declined', 'lost']);

function turnOf(s: CodexState, ch: Changes, turnId: string, at?: string): DraftTurn | null {
	if (!turnId || s.removed.has(turnId)) return null;
	const t = s.byId.get(turnId);
	if (t) return t;
	if (s.earlierIds.includes(turnId)) return null;
	return newTurn(s, ch, turnId, null, at);
}

function diffCounts(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split('\n')) {
		if (line.startsWith('+') && !line.startsWith('+++')) added++;
		else if (line.startsWith('-') && !line.startsWith('---')) removed++;
	}
	return { added, removed };
}

/** Upserts one item into its turn. `done`: the item is complete (item/completed, a snapshot). */
function upsertItem(s: CodexState, ch: Changes, t: DraftTurn, item: Json, done: boolean): void {
	const id = str(item.id);
	const type = str(item.type);
	if (!id || !type) return;
	if (s.codex.final.has(id) && !done) return;
	ch.touch(t.id);
	const known = s.codex.items.get(id);
	if (!known) s.codex.items.set(id, { turn: t.id, entries: [] });
	const slot = s.codex.items.get(id)!;
	if (done) s.codex.final.add(id);
	const entry = <E extends Entry>(e: E): E => {
		const had = t.byId.get(e.id);
		if (!had) {
			addEntry(t, e);
			if (!slot.entries.includes(e.id)) slot.entries.push(e.id);
			return e;
		}
		return had as E;
	};
	switch (type) {
		case 'userMessage': {
			const u = userText(item);
			const clientId = str(item.clientId);
			if (clientId) s.codex.landed.add(clientId);
			const isFirst = !t.prompt && !t.entries.some((e) => e.t === 'steer' || e.t === 'text' || e.t === 'call');
			if (t.prompt === null && (isFirst || slot.entries.length === 0 && !t.entries.length)) {
				if (!t.entries.some((e) => e.id === id)) {
					t.prompt = { text: u.text, ...(u.spoken ? { spoken: true } : {}), ...(u.images ? { images: u.images } : {}) };
					slot.entries.push(`prompt:${id}`);
				}
				return;
			}
			if (slot.entries.includes(`prompt:${id}`)) return;
			const e = entry<Entry>({ t: 'steer', id, text: u.text, ...(u.spoken ? { spoken: true } : {}) });
			if (e.t === 'steer') e.text = u.text;
			return;
		}
		case 'agentMessage': {
			const phase = item.phase === 'commentary' || item.phase === 'final' ? item.phase : undefined;
			const e = entry<Entry>({ t: 'text', id, md: '' });
			if (e.t === 'text') {
				if (typeof item.text === 'string' && (done || item.text)) e.md = item.text;
				if (phase) e.phase = phase;
			}
			return;
		}
		case 'reasoning': {
			const summary = Array.isArray(item.summary) ? item.summary.map((x) => (typeof x === 'string' ? x : isRec(x) ? str(x.text) : '')).filter(Boolean).join('\n\n') : '';
			const e = entry<Entry>({ t: 'thinking', id, md: null });
			if (e.t === 'thinking' && summary) e.md = summary;
			return;
		}
		case 'fileChange': {
			const changes = Array.isArray(item.changes) ? item.changes.filter(isRec) : [];
			const status = callStatus(item.status);
			changes.forEach((c, i) => {
				const kind = isRec(c.kind) ? str(c.kind.type) : str(c.kind);
				const op = kind === 'add' ? 'created' : kind === 'delete' ? 'deleted' : 'edited';
				const counts = diffCounts(str(c.diff));
				const e = entry<Entry>({ t: 'change', id: `${id}:${i}`, path: str(c.path), op, ...counts, status });
				if (e.t === 'change' && !(TERMINAL.has(e.status) && !done)) {
					e.status = status;
					Object.assign(e, counts);
				}
			});
			return;
		}
		case 'contextCompaction':
			entry({ t: 'compaction', id, md: null });
			return;
		case 'enteredReviewMode':
		case 'exitedReviewMode':
			entry({ t: 'notice', id, text: type === 'enteredReviewMode' ? 'Gjennomgang startet' : 'Gjennomgang ferdig', tone: 'info', at: new Date(num(item.startedAtMs) ?? 0).toISOString() });
			return;
		default: {
			const call = callFor(type, item);
			const e = entry<Entry>({ t: 'call', id, call });
			if (e.t !== 'call') return;
			const c = e.call;
			const status = call.status;
			if (!TERMINAL.has(c.status) || done) {
				// A call waiting on our approval stays pending until the request goes.
				if (!(c.status === 'pending' && status === 'running')) c.status = status;
			}
			c.title = call.title;
			if (call.exitCode !== undefined) c.exitCode = call.exitCode;
			if (call.durationMs !== undefined) c.durationMs = call.durationMs;
			if (call.output !== undefined && (done || call.output)) c.output = keepTail(call.output);
			if (call.raw !== undefined) c.raw = call.raw;
			if (call.startMs !== undefined) c.startMs = call.startMs;
			if (call.endMs !== undefined) c.endMs = call.endMs;
		}
	}
}

function callFor(type: string, item: Json): DraftCall {
	const id = str(item.id);
	const status = callStatus(item.status);
	const startMs = num(item.startedAtMs);
	const endMs = num(item.completedAtMs);
	const times = { ...(startMs !== undefined ? { startMs } : {}), ...(endMs !== undefined ? { endMs } : {}) };
	const kind = (k: ToolKind) => k;
	switch (type) {
		case 'commandExecution':
			return {
				id, kind: kind('command'), name: type, title: str(item.command), status,
				...(num(item.exitCode) !== undefined ? { exitCode: num(item.exitCode)! } : {}),
				...(num(item.durationMs) !== undefined ? { durationMs: num(item.durationMs)! } : {}),
				...(typeof item.aggregatedOutput === 'string' ? { output: item.aggregatedOutput } : {}),
				...times,
			};
		case 'mcpToolCall':
			return { id, kind: 'mcp', name: type, title: `${str(item.server)} · ${str(item.tool)}`, status, ...(num(item.durationMs) !== undefined ? { durationMs: num(item.durationMs)! } : {}), ...times };
		case 'webSearch':
			return { id, kind: 'web', name: type, title: str(item.query) || (isRec(item.action) ? str(item.action.query) || str(item.action.url) : '') || 'web search', status: item.status === undefined ? 'done' : status, ...times };
		case 'collabAgentToolCall':
			return { id, kind: 'agent', name: type, title: str(item.prompt) || str(item.tool) || type, status, ...times };
		default: {
			const raw = JSON.stringify(item);
			return { id, kind: 'other', name: type, title: type, status: item.status === undefined ? 'unknown' : status, raw: raw.length > 2048 ? raw.slice(0, 2048) : raw, ...times };
		}
	}
}

function applyTurn(s: CodexState, ch: Changes, turn: Json, done: boolean): void {
	const id = str(turn.id);
	const t = turnOf(s, ch, id, iso(turn.startedAt));
	if (!t) return;
	ch.touch(t.id);
	if (!t.startedAt && iso(turn.startedAt)) t.startedAt = iso(turn.startedAt);
	for (const item of Array.isArray(turn.items) ? turn.items : []) if (isRec(item)) upsertItem(s, ch, t, item, done || turn.itemsView === 'full' && str(item.status) !== 'inProgress');
	const status = str(turn.status);
	if (t.outcome) return; // nothing goes back (U58)
	if (status === 'completed' || status === 'interrupted' || status === 'failed') {
		t.live = false;
		t.outcome = status === 'completed' ? 'completed' : status === 'interrupted' ? 'aborted' : 'failed';
		const end = iso(turn.completedAt);
		if (end) t.endedAt = end;
		const d = num(turn.durationMs);
		if (d !== undefined) t.workedMs = d;
		else if (t.startedAt && t.endedAt) t.workedMs = Date.parse(t.endedAt) - Date.parse(t.startedAt);
		const err = isRec(turn.error) ? str(turn.error.message) : '';
		if (status === 'failed' && err) {
			t.error = err;
			addEntry(t, { t: 'notice', id: `error:${id}`, text: err, tone: 'warn', at: t.endedAt ?? new Date(0).toISOString() });
		}
		// Calls a finished turn left without an outcome are unknown (U48).
		for (const e of t.entries) if (e.t === 'call' && (e.call.status === 'running' || e.call.status === 'pending')) e.call.status = 'unknown';
	} else if (status === 'inProgress') t.live = true;
}

function sortTurns(s: CodexState): void {
	const at = (t: DraftTurn) => (t.startedAt ? Date.parse(t.startedAt) : Number.POSITIVE_INFINITY);
	const order = new Map(s.turns.map((t, i) => [t.id, i] as const));
	// startedAt is whole seconds; turn ids are UUIDv7 (time-ordered), so they break a tie.
	s.turns.sort((a, b) => at(a) - at(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) || order.get(a.id)! - order.get(b.id)!);
}

function snapshot(s: CodexState, ch: Changes, ev: ThreadEvent): void {
	const m = ev.msg;
	if (ev.gen > s.codex.gen) s.codex.gen = ev.gen;
	if (ev.epoch > s.codex.epoch) {
		s.codex.epoch = ev.epoch;
		// Requests of an older connection: the server delivers those still pending again.
		for (const [k, r] of s.codex.requests) if (r.epoch < ev.epoch) s.codex.requests.delete(k);
	}
	const thread = isRec(m.thread) ? m.thread : null;
	if (thread) {
		if (str(thread.id)) s.codex.threadId = str(thread.id);
		if (str(thread.name)) s.facts.title = str(thread.name);
		if (str(thread.cwd)) s.facts.cwd = str(thread.cwd);
		if (str(thread.cliVersion)) s.facts.version = str(thread.cliVersion);
		if (isRec(thread.gitInfo) && str(thread.gitInfo.branch)) s.facts.branch = str(thread.gitInfo.branch);
		if (str(thread.model)) s.facts.model = { value: str(thread.model), asOf: 'live' };
		if (str(thread.reasoningEffort)) s.facts.effort = { value: str(thread.reasoningEffort), asOf: 'live' };
		const st = isRec(thread.status) ? str(thread.status.type) : '';
		if (st === 'idle' || st === 'active') s.codex.status = st;
		for (const turn of Array.isArray(thread.turns) ? thread.turns : []) if (isRec(turn)) applyTurn(s, ch, turn, true);
	}
	settings(s, m);
	const page = isRec(m.initialTurnsPage) ? m.initialTurnsPage : isRec(m.page) ? m.page : null;
	if (page) {
		const data = Array.isArray(page.data) ? page.data.filter(isRec) : [];
		for (const turn of [...data].reverse()) applyTurn(s, ch, turn, true);
		s.codex.moreBefore = str(page.nextCursor) || null;
	}
	sortTurns(s);
}

function settings(s: CodexState, m: Json): void {
	if (str(m.model)) s.facts.model = { value: str(m.model), asOf: 'live' };
	if (typeof m.reasoningEffort === 'string' || m.reasoningEffort === null) {
		if (m.reasoningEffort) s.facts.effort = { value: str(m.reasoningEffort), asOf: 'live' };
		else delete s.facts.effort;
	}
	if (typeof m.effort === 'string') s.facts.effort = { value: m.effort, asOf: 'live' };
	const sandbox = isRec(m.sandbox) ? str(m.sandbox.type) : isRec(m.sandboxPolicy) ? str(m.sandboxPolicy.type) : '';
	if (str(m.approvalPolicy) || sandbox || str(m.approvalsReviewer)) {
		s.facts.codexMode = {
			...(s.facts.codexMode ?? {}),
			...(str(m.approvalPolicy) ? { approvalPolicy: str(m.approvalPolicy) } : {}),
			...(sandbox ? { sandbox } : {}),
			...(str(m.approvalsReviewer) ? { reviewer: str(m.approvalsReviewer) } : {}),
		};
	}
	if (str(m.cwd)) s.facts.cwd = str(m.cwd);
}

function notification(s: CodexState, ch: Changes, ev: ThreadEvent): void {
	const method = str(ev.msg.method);
	const p = isRec(ev.msg.params) ? ev.msg.params : {};
	if (s.codex.threadId && str(p.threadId) && str(p.threadId) !== s.codex.threadId) return;
	switch (method) {
		case 'turn/started':
		case 'turn/completed':
			if (isRec(p.turn)) applyTurn(s, ch, p.turn, method === 'turn/completed');
			sortTurns(s);
			return;
		case 'item/started':
		case 'item/completed': {
			if (!isRec(p.item)) return;
			const t = turnOf(s, ch, str(p.turnId), undefined);
			if (t) upsertItem(s, ch, t, p.item, method === 'item/completed');
			return;
		}
		case 'item/agentMessage/delta':
		case 'item/reasoning/summaryTextDelta':
		case 'item/commandExecution/outputDelta': {
			const id = str(p.itemId);
			if (s.codex.final.has(id)) return;
			const t = turnOf(s, ch, str(p.turnId), undefined);
			if (!t) return;
			const delta = str(p.delta);
			let e = t.byId.get(id);
			if (!e) {
				if (method === 'item/commandExecution/outputDelta') return;
				e = addEntry(t, method === 'item/agentMessage/delta' ? { t: 'text', id, md: '' } : { t: 'thinking', id, md: null });
				s.codex.items.set(id, { turn: t.id, entries: [id] });
			}
			if (e.t === 'text') e.md += delta;
			else if (e.t === 'thinking') e.md = (e.md ?? '') + delta;
			else if (e.t === 'call') e.call.output = keepTail((e.call.output ?? '') + delta);
			ch.touch(t.id);
			return;
		}
		case 'turn/plan/updated': {
			const t = turnOf(s, ch, str(p.turnId), undefined);
			if (!t) return;
			const items = (Array.isArray(p.plan) ? p.plan : []).filter(isRec).map((x) => ({
				text: str(x.step),
				status: (x.status === 'completed' ? 'completed' : x.status === 'inProgress' || x.status === 'in_progress' ? 'in_progress' : 'pending') as 'pending' | 'in_progress' | 'completed',
			}));
			const e = addEntry(t, { t: 'todo', id: `plan:${t.id}`, items });
			if (e.t === 'todo') {
				e.items = items;
				if (str(p.explanation)) e.explanation = str(p.explanation);
			}
			ch.touch(t.id);
			return;
		}
		case 'turn/diff/updated': {
			const t = turnOf(s, ch, str(p.turnId), undefined);
			if (!t) return;
			const unified = str(p.diff);
			const files = [...unified.matchAll(/^diff --git a\/(.+?) b\//gm)].map((x) => x[1]!);
			const e = addEntry(t, { t: 'diff', id: `diff:${t.id}`, unified, files });
			if (e.t === 'diff') {
				e.unified = unified;
				e.files = files;
			}
			ch.touch(t.id);
			return;
		}
		case 'thread/tokenUsage/updated': {
			const u = isRec(p.tokenUsage) ? p.tokenUsage : {};
			const last = isRec(u.last) ? num(u.last.totalTokens) : undefined;
			const window = num(u.modelContextWindow);
			if (last !== undefined) s.facts.context = { used: last, ...(window ? { window, windowSource: 'agent' as const } : {}) };
			return;
		}
		case 'thread/settings/updated':
			if (isRec(p.threadSettings)) settings(s, p.threadSettings);
			return;
		case 'thread/name/updated':
			if (str(p.threadName)) s.facts.title = str(p.threadName);
			return;
		case 'thread/status/changed': {
			const st = isRec(p.status) ? str(p.status.type) : '';
			if (st === 'idle' || st === 'active') s.codex.status = st;
			return;
		}
		case 'account/rateLimits/updated': {
			const r = isRec(p.rateLimits) ? p.rateLimits : p;
			const limits: Array<{ name: string; usedPercent: number }> = [];
			for (const [name, v] of Object.entries(r)) if (isRec(v) && num(v.usedPercent) !== undefined) limits.push({ name, usedPercent: num(v.usedPercent)! });
			if (limits.length) s.facts.limits = limits;
			return;
		}
		case 'error': {
			if (p.willRetry === true) return;
			const t = turnOf(s, ch, str(p.turnId), undefined);
			const msg = isRec(p.error) ? str(p.error.message) : '';
			if (t && msg) {
				addEntry(t, { t: 'notice', id: `error:${t.id}`, text: msg, tone: 'warn', at: new Date(num(ev.msg.emittedAtMs) ?? 0).toISOString() });
				ch.touch(t.id);
			}
			return;
		}
		case 'thread/started':
		case 'thread/readState/changed':
		case 'thread/goal/cleared':
		case 'remoteControl/status/changed':
		case 'warning':
		case 'deprecationNotice':
		case 'skills/changed':
			return;
		default:
			countRaw(s, method || '(no method)');
	}
}

function request(s: CodexState, ch: Changes, ev: ThreadEvent): void {
	const m = ev.msg;
	const rpcId = typeof m.id === 'number' || typeof m.id === 'string' ? m.id : null;
	if (rpcId === null) return;
	const p = isRec(m.params) ? m.params : {};
	if (s.codex.threadId && str(p.threadId) && str(p.threadId) !== s.codex.threadId) return;
	const key = `${ev.gen}:${rpcId}`;
	const r: CodexRequest = { key, rpcId, method: str(m.method), params: p, epoch: ev.epoch, gen: ev.gen, ...(str(p.turnId) ? { turnId: str(p.turnId) } : {}), ...(str(p.itemId) ? { itemId: str(p.itemId) } : {}) };
	s.codex.requests.set(key, r);
	if (r.itemId && r.turnId) {
		const e = s.byId.get(r.turnId)?.byId.get(r.itemId);
		if (e && e.t === 'call' && !TERMINAL.has(e.call.status)) e.call.status = 'pending';
		ch.touch(r.turnId);
	}
}

function resolved(s: CodexState, ch: Changes, ev: ThreadEvent): void {
	const p = isRec(ev.msg.params) ? ev.msg.params : ev.msg;
	const id = p.requestId;
	const key = `${ev.gen}:${String(id)}`;
	const r = s.codex.requests.get(key);
	if (!r) return;
	s.codex.requests.delete(key);
	if (r.itemId && r.turnId) {
		const e = s.byId.get(r.turnId)?.byId.get(r.itemId);
		if (e && e.t === 'call' && e.call.status === 'pending') e.call.status = 'running';
		ch.touch(r.turnId);
	}
}

/** The request the thread waits on now: the oldest of the newest epoch. */
export function codexPending(s: CodexState): CodexRequest | null {
	let best: CodexRequest | null = null;
	for (const r of s.codex.requests.values()) if (r.epoch === s.codex.epoch && r.gen === s.codex.gen) if (!best) best = r;
	return best;
}

export const codexReducer: ConversationReducer<ThreadEvent, CodexState> = {
	empty: emptyCodex,
	reduce(state, batch) {
		const ch = new Changes();
		for (const ev of batch) {
			try {
				if (ev.gen < state.codex.gen || ev.epoch < state.codex.epoch) continue;
				if (ev.kind === 'snapshot') snapshot(state, ch, ev);
				else if (ev.epoch !== state.codex.epoch && state.codex.epoch !== 0) continue;
				else if (ev.kind === 'notification') notification(state, ch, ev);
				else if (ev.kind === 'request') request(state, ch, ev);
				else if (ev.kind === 'resolved') resolved(state, ch, ev);
			} catch {
				countRaw(state, '(failed)');
			}
		}
		return ch.result();
	},
	fork(state) {
		const base = cloneBase(state);
		const c = state.codex;
		return {
			...base,
			codex: { ...c, items: new Map([...c.items].map(([k, v]) => [k, { ...v, entries: [...v.entries] }])), final: new Set(c.final), requests: new Map(c.requests), landed: new Set(c.landed) },
		};
	},
};

/**
 * An App Server recording (`{ dir, msg, epoch?, client? }` per line, as Gjetr Obsidian's) → thread
 * events: server requests, notifications, `serverRequest/resolved`, and the results of our own
 * `thread/resume`/`thread/read` as snapshots. Our requests and other results are left out.
 */
export function eventsFromRecording(lines: ReadonlyArray<{ dir: string; msg: Json; epoch?: number; client?: string }>, gen = 1): ThreadEvent[] {
	const asked = new Map<string, string>();
	const out: ThreadEvent[] = [];
	for (const l of lines) {
		const epoch = l.epoch ?? 1;
		const m = l.msg;
		const k = `${l.client ?? ''}:${epoch}:${String(m.id)}`;
		if (l.dir === 'out') {
			if (typeof m.method === 'string') asked.set(k, m.method);
			continue;
		}
		if (l.dir !== 'in') continue;
		if (typeof m.method === 'string') {
			if (m.method === 'serverRequest/resolved') out.push({ epoch, gen, kind: 'resolved', msg: m });
			else if (m.id !== undefined) out.push({ epoch, gen, kind: 'request', msg: m });
			else out.push({ epoch, gen, kind: 'notification', msg: m });
			continue;
		}
		const method = asked.get(k);
		if ((method === 'thread/resume' || method === 'thread/read' || method === 'thread/start') && isRec(m.result)) out.push({ epoch, gen, kind: 'snapshot', msg: m.result });
	}
	return out;
}
