// The host's rows, turns and requests as the tools show them, and which session an argument means. Pure.
import type { Machine, Term } from '@gjetr/protocol';
import type { AgentPage, AgentReceipt } from '@gjetr/protocol/v3';
import type { Workspace } from './link.ts';
import type { Delivery, Session } from './schemas.ts';

/** One line, without control characters, for a name in a sentence or a log. */
export const oneLine = (s: string, max: number): string => {
	const line = s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
	return line.length > max ? `${head(line, max - 1)}…` : line;
};

/** The first `max` characters, never half of a surrogate pair. */
export const head = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, /[\uD800-\uDBFF]/.test(s[max - 1]!) ? max - 1 : max));

export const ageS = (iso: string, now: number): number | undefined => {
	const t = Date.parse(iso);
	return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : undefined;
};
export function span(seconds: number): string {
	if (seconds < 90) return `${Math.round(seconds)} s`;
	if (seconds < 90 * 60) return `${Math.round(seconds / 60)} min`;
	return seconds < 48 * 3600 ? `${Math.round(seconds / 3600)} h` : `${Math.round(seconds / 86400)} days`;
}
export const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'}`;

// ---------- sessions ----------

export const idOf = (ws: Pick<Workspace, 'host'>, addr: string): string => (addr.includes('/') ? addr : `${ws.host}/${addr}`);
/** Agents, and what the host shows as one. Shells and helper terminals are not sessions. */
export const isSession = (t: Term): boolean => t.isAgent || t.session !== undefined;
export const sessionsOf = (ws: Workspace): Term[] => [...ws.terms.values()].filter(isSession);

const KINDS = { 'codex-command': 'command', permission: 'permission', question: 'question', plan: 'plan', trust: 'trust', other: 'other' } as const;

export function stateOf(t: Term): Session['state'] {
	// A Codex that asks goes on as `working` to hc: the request it shows says more than its status.
	if (t.request) return 'blocked';
	const s = t.status?.state;
	return s === 'done' || s === 'idle' ? 'idle' : s === 'working' || s === 'blocked' || s === 'error' ? s : 'unknown';
}

export function sessionOf(ws: Workspace, t: Term, now: number): Session {
	// When the status changed, which is when the state did only if it is the status that says it.
	const since = t.statusAt && !(t.request && t.status?.state !== 'blocked') ? ageS(t.statusAt, now) : undefined;
	const ended = t.lastTurnEndedAt ? ageS(t.lastTurnEndedAt, now) : undefined;
	return {
		id: idOf(ws, t.addr),
		machine: t.machine,
		...(t.name ? { name: oneLine(t.name, 100) } : {}),
		...(t.title ? { title: oneLine(t.title, 200) } : {}),
		agent: t.session ?? t.agent ?? 'unknown',
		folder: t.cwd,
		state: stateOf(t),
		...(since !== undefined ? { state_since: t.statusAt!, state_age_s: since } : {}),
		...(ended !== undefined ? { last_turn_ended_at: t.lastTurnEndedAt!, last_turn_ended_age_s: ended } : {}),
		...(t.request ? { request: { id: t.request.id, kind: KINDS[t.request.kind], summary: oneLine(t.request.summary, 300), answerable: t.request.decidable && !ws.requireTap } } : {}),
		...(t.heldMessages ? { held_messages: t.heldMessages } : {}),
		...(t.origin === 'mcp' ? { origin: 'chat' as const } : {}),
		...(t.session ? {} : { limited: t.sessionWhy ?? 'The host has no conversation view for this agent.' }),
	};
}

/** The session in a sentence: its id, and its name when it has one. */
export const label = (s: Pick<Session, 'id' | 'name'>): string => (s.name ? `${s.id} (${oneLine(s.name, 40)})` : s.id);

/** " (for 6 min)", or nothing when hc has no stamp. */
export const forLong = (s: Session): string => (s.state_age_s === undefined ? '' : ` (for ${span(s.state_age_s)})`);

export function stateWords(s: Session): string {
	switch (s.state) {
		case 'working':
			return `is working${forLong(s)}`;
		case 'blocked':
			return `is waiting on an answer${forLong(s)}`;
		case 'error':
			return `has stopped on an error${forLong(s)}`;
		case 'unknown':
			return 'has not said what it is doing';
		case 'idle':
			return s.last_turn_ended_age_s !== undefined ? `is idle; its last turn ended ${span(s.last_turn_ended_age_s)} ago` : `is idle${forLong(s)}`;
	}
}

const words = (q: string): string[] => q.toLowerCase().split(/\s+/).filter(Boolean);
/** Every word of the query is somewhere in the session's name, title, folder or agent. */
export function matches(t: Term, query: string): boolean {
	const hay = [t.name, t.title, t.cwd, t.session, t.agent].filter(Boolean).join('\n').toLowerCase();
	return words(query).every((w) => hay.includes(w));
}

const ORDER: Record<Session['state'], number> = { blocked: 0, error: 1, working: 2, unknown: 3, idle: 3 };
export const byNeed = (a: Term, b: Term): number => ORDER[stateOf(a)] - ORDER[stateOf(b)] || Date.parse(b.statusAt ?? '1970-01-01') - Date.parse(a.statusAt ?? '1970-01-01');

/** A terminal's own id at the end of an address, as hc counts them: a digit first, then digits and most letters (t7, t1y7). */
const TERMINAL = /\/t[1-9][0-9b-df-hjkmnp-tv-z]*$/;

export type Found =
	/** `term`: its row, missing for a terminal the host does not list (an agent that moved to another). */
	| { ok: true; addr: string; term?: Term }
	| { ok: false; reason: 'ambiguous_session' | 'unknown_session' | 'session_gone' | 'not_an_agent' | 'machine_unreachable' | 'unknown_machine'; summary: string; candidates: Term[] };

/** The one session an argument means: an id first, then an exact name, then a terminal's id on the host's own machine. */
export function findSession(ws: Workspace, arg: string): Found {
	const q = arg.trim();
	const all = [...ws.terms.values()];
	const said = `"${oneLine(q, 80)}"`;
	const reach = (t: Term): Found => {
		const id = idOf(ws, t.addr);
		if (!isSession(t)) return { ok: false, reason: 'not_an_agent', summary: `${id} runs no coding agent.`, candidates: [] };
		if (unreachable(ws, t.machine)) return { ok: false, reason: 'machine_unreachable', summary: `${t.machine} is unreachable.`, candidates: [] };
		return { ok: true, addr: t.addr, term: t };
	};
	const many = (found: Term[]): Found => ({ ok: false, reason: 'ambiguous_session', summary: `${said} matches ${found.length} sessions: ${found.slice(0, 10).map((t) => idOf(ws, t.addr)).join(', ')}.`, candidates: found });
	const byId = all.filter((t) => idOf(ws, t.addr) === q);
	if (byId.length) return byId.length === 1 ? reach(byId[0]!) : many(byId);
	const sessions = sessionsOf(ws);
	const exact = sessions.filter((t) => t.name === q);
	const named = exact.length ? exact : sessions.filter((t) => t.name?.toLowerCase() === q.toLowerCase());
	if (named.length) return named.length === 1 ? reach(named[0]!) : many(named);
	const own = ws.terms.get(q);
	if (own && !q.includes('/')) return reach(own);
	// An id of a terminal that is not listed: gone, or moved (the host knows), or on a machine that does not answer.
	const slash = q.indexOf('/');
	if (slash > 0 && TERMINAL.test(q)) {
		const machine = q.slice(0, slash);
		if (!ws.machines.some((m) => m.name === machine)) return { ok: false, reason: 'unknown_machine', summary: `There is no machine "${oneLine(machine, 80)}". Machines: ${machineNames(ws)}.`, candidates: [] };
		if (unreachable(ws, machine)) return { ok: false, reason: 'machine_unreachable', summary: `${machine} is unreachable.`, candidates: [] };
		return { ok: true, addr: machine === ws.host ? q.slice(slash + 1) : q };
	}
	const like = words(q).length ? sessions.filter((t) => matches(t, q)).sort(byNeed) : [];
	return { ok: false, reason: 'unknown_session', summary: `No session is named ${said}.${like.length ? ` ${count(like.length, 'session')} mention it.` : ''}`, candidates: like };
}

const unreachable = (ws: Workspace, machine: string): boolean => ws.machines.find((m) => m.name === machine)?.state === 'unreachable';
export const machineState = (m: Machine): 'connected' | 'unreachable' => (m.state === 'unreachable' ? 'unreachable' : 'connected');
export const machineNames = (ws: Workspace): string => ws.machines.map((m) => m.name).join(', ');

// ---------- turns ----------

export const PROMPT_CHARS = 2000;
export const REPLY_CHARS = 6000;

type Turn = AgentPage['turns'][number];
type TextEntry = Extract<Turn['entries'][number], { kind: 'text' }>;

const omitted = (cuts: ReadonlyArray<{ path: ReadonlyArray<string | number>; omitted: number }> | undefined, at: string): number =>
	(cuts ?? []).filter((c) => c.path[0] === at).reduce((n, c) => n + c.omitted, 0);

/** A turn's answer as the host reads it: Codex says which text is final; Claude's is every text after its last tool call. Before there is one, the latest text. */
function replyOf(t: Turn, agent: AgentPage['agent']): TextEntry[] {
	const texts = (from: number) => t.entries.slice(from).filter((e): e is TextEntry => e.kind === 'text' && e.text.trim() !== '');
	const latest = texts(0).slice(-1);
	if (agent === 'codex') return texts(0).filter((e) => e.phase === 'final').slice(-1).concat(latest).slice(0, 1);
	const answer = texts(t.entries.findLastIndex((e) => e.kind === 'tool') + 1);
	return answer.length ? answer : latest;
}

export function turnOf(t: Turn, agent: AgentPage['agent']) {
	const entries = replyOf(t, agent);
	const whole = entries.map((e) => e.text.trim()).join('\n\n');
	const prompt = head(t.prompt, PROMPT_CHARS);
	const reply = head(whole, REPLY_CHARS);
	const promptOut = t.prompt.length - prompt.length + omitted(t.cuts, 'prompt');
	const replyOut = whole.length - reply.length + entries.reduce((n, e) => n + omitted(e.cuts, 'text'), 0);
	const added = t.entries.flatMap((e) => (e.kind === 'steer' ? [oneLine(e.text, 500)] : []));
	return {
		id: t.id,
		n: t.n,
		prompt,
		...(added.length ? { added: added.slice(-10) } : {}),
		reply,
		...(promptOut || replyOut ? { cut: { ...(promptOut ? { prompt_chars_left_out: promptOut } : {}), ...(replyOut ? { reply_chars_left_out: replyOut } : {}) } } : {}),
		running: t.live,
		...(t.outcome ? { outcome: t.outcome } : {}),
		...(t.ts ? { started_at: t.ts } : {}),
		...(t.endedTs ? { ended_at: t.endedTs } : {}),
		tool_calls: t.entries.filter((e) => e.kind === 'tool').length,
		failed_tool_calls: t.failedCalls ?? 0,
	};
}

// ---------- requests ----------

export type Card = NonNullable<AgentPage['pending']>;
export type Decision = 'approve' | 'approve_always' | 'deny';
const COMMAND_CHARS = 16_000;
const PLAN_CHARS = 8000;

export function decisionsOf(c: Card): Decision[] {
	if (c.kind !== 'codex-command') return [];
	const has = (...d: string[]) => c.decisions.some((x) => d.includes(x));
	return [
		...(has('accept') ? (['approve'] as const) : []),
		...(has('acceptWithExecpolicyAmendment', 'acceptForSession') ? (['approve_always'] as const) : []),
		...(has('decline', 'cancel') ? (['deny'] as const) : []),
	];
}

/** What the host's lasting approval would allow: the rule Codex proposes when it does, else the rest of the session. */
export function lastingOf(c: Card): string | undefined {
	if (c.kind !== 'codex-command') return undefined;
	if (c.decisions.includes('acceptWithExecpolicyAmendment')) return c.amendment ? `Commands that begin with: ${c.amendment}` : "The rule Codex proposes for commands like it";
	return c.decisions.includes('acceptForSession') ? 'The same request for the rest of this session' : undefined;
}

export type NotAnswerable = { reason: 'not_answerable' | 'tap_required' | 'already_answered'; why: string };
/** Why answer_agent_request cannot answer it now, or null when it can. */
export function whyNot(c: Card, requireTap: boolean): NotAnswerable | null {
	if (c.kind !== 'codex-command') return { reason: 'not_answerable', why: 'This kind of request cannot be answered from here; it is answered in the terminal or the Gjetr app.' };
	if (c.state !== 'open') return { reason: 'already_answered', why: 'An answer to it was sent already.' };
	if (requireTap || !c.answerable.voice) return { reason: 'tap_required', why: 'This host is set to require a tap in the Gjetr app for approvals.' };
	return c.answerable.now === 'yes' ? null : { reason: 'not_answerable', why: 'It is answered in the terminal or the Gjetr app.' };
}

export function requestOf(c: Card, requireTap: boolean) {
	const no = whyNot(c, requireTap);
	const decisions = decisionsOf(c);
	const lasting = lastingOf(c);
	let cut = false;
	const short = (s: string, max: number): string => {
		if (s.length > max) cut = true;
		return head(s, max);
	};
	const more = (() => {
		switch (c.kind) {
			case 'codex-command':
				return { summary: oneLine(c.command, 300), command: short(c.command, COMMAND_CHARS), folder: c.cwd, ...(c.reason ? { agent_reason: c.reason } : {}) };
			case 'permission': {
				const command = c.command ?? c.body;
				if (c.bodyCut) cut = true;
				return { summary: oneLine(`${c.tool}: ${c.title}`, 300), ...(command ? { command: short(command, COMMAND_CHARS) } : {}), ...(c.path ? { path: c.path } : {}), ...(c.reason ? { agent_reason: c.reason } : {}) };
			}
			case 'question':
				return { summary: oneLine(c.questions[0]?.question ?? 'A question', 300), questions: c.questions.map((q) => ({ question: short(q.question, 2000), options: q.options.map((o) => short(o.label, 500)) })) };
			case 'plan':
				if (c.cut) cut = true;
				return { summary: 'A plan to approve', ...(c.md ? { plan: short(c.md, PLAN_CHARS) } : {}) };
			case 'trust':
				return { summary: 'Whether to trust the folder', folder: c.folder };
			case 'other':
				return { summary: oneLine(c.label, 300) };
		}
	})();
	return {
		id: c.id,
		kind: KINDS[c.kind],
		...more,
		answerable: !no,
		...(no ? { not_answerable_because: no.why } : {}),
		...(decisions.length ? { decisions } : {}),
		...(lasting ? { approve_always_adds: lasting } : {}),
		...(cut ? { cut: true as const } : {}),
	};
}

// ---------- receipts ----------

export const DELIVERY: Record<AgentReceipt['state'], Delivery> = { landed: 'delivered', 'handed-over': 'sent', queued: 'held', 'not-sent': 'not_sent', unknown: 'unknown' };
const MESSAGE: Record<AgentReceipt['state'], 'sent' | 'held' | 'failed' | 'unknown'> = { landed: 'sent', 'handed-over': 'sent', queued: 'held', 'not-sent': 'failed', unknown: 'unknown' };

export const messageOf = (m: AgentPage['messages'][number]) => ({ message_id: m.promptId, state: MESSAGE[m.state], at: m.at, preview: oneLine(m.text, 120), ...(m.reason ? { error: m.reason } : {}) });

// ---------- folders ----------

export interface Folder {
	machine: string;
	folder: string;
}
/** The folders the host knows: where its terminals are, and Herdr's spaces on its own machine. */
export function knownFolders(ws: Workspace): Folder[] {
	const all = [...[...ws.terms.values()].map((t) => ({ machine: t.machine, folder: t.cwd })), ...ws.spaces.map((s) => ({ machine: ws.host, folder: s.folder }))];
	const seen = new Map(all.map((f) => ({ ...f, folder: f.folder.replace(/(?<=.)\/+$/, '') })).filter((f) => f.folder.startsWith('/') && !f.folder.endsWith(' (deleted)')).map((f) => [`${f.machine}\n${f.folder}`, f]));
	return [...seen.values()].sort((a, b) => a.machine.localeCompare(b.machine) || a.folder.localeCompare(b.folder));
}
export const isFolderName = (folder: string): boolean => !folder.includes('/') && !['~', '.', '..'].includes(folder);
const base = (p: string): string => p.slice(p.lastIndexOf('/') + 1);
const inHome = (p: string): string => p.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, '~');

/** The known folders an argument may mean, by the host's own rule for a name: as written, else whatever its case. */
export function foldersLike(known: readonly Folder[], folder: string): Folder[] {
	const at = folder.replace(/(?<=.)\/+$/, '');
	if (!isFolderName(at)) return known.filter((f) => f.folder === at || (at.startsWith('~') && inHome(f.folder) === at));
	const exact = known.filter((f) => base(f.folder) === at);
	return exact.length ? exact : known.filter((f) => base(f.folder).toLowerCase() === at.toLowerCase());
}

/** How many letters apart two short words are. */
function apart(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
		row = next;
	}
	return row[b.length]!;
}
/** The known folders whose names are nearest to one that is not known. */
export function nearFolders(known: readonly Folder[], folder: string, max = 5): Folder[] {
	const name = base(folder.replace(/\/+$/, '')).toLowerCase().slice(0, 100);
	if (!name) return [];
	const far = (f: Folder): number => {
		const b = base(f.folder).toLowerCase().slice(0, 100);
		return b.includes(name) || (b.length > 2 && name.includes(b)) ? 0 : apart(name, b);
	};
	return known.map((f) => ({ f, d: far(f) })).filter((x) => x.d <= (name.length < 4 ? 1 : Math.max(2, Math.floor(name.length / 3)))).sort((a, b) => a.d - b.d).slice(0, max).map((x) => x.f);
}
