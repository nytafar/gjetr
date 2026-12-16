// The reducers' draft of a conversation (design 05, 5.2): agent-neutral turns of entries, folded
// in place. `project()` turns it into the wire model; the draft keeps no wire limits, groups or keys
// of groups, only what the source said, in order.
import type { Prompt, TodoItem, ToolCall, ToolKind, ToolStatus, Turn } from './model.ts';

export interface DraftCall {
	id: string;
	kind: ToolKind;
	name: string;
	title: string;
	status: ToolStatus;
	exitCode?: number;
	durationMs?: number;
	/** Output so far, kept to the last 64 KiB (the wire gets 2 KiB). */
	output?: string;
	raw?: string;
	continues?: string;
	subagent?: ToolCall['subagent'];
	/** Runs on after the turn (a background command or agent): stays running until its notification (U47). */
	background?: boolean;
	startMs?: number;
	endMs?: number;
}

export type Entry =
	| { t: 'text'; id: string; md: string; phase?: 'commentary' | 'final' }
	| { t: 'thinking'; id: string; md: string | null; seconds?: number }
	| { t: 'call'; id: string; call: DraftCall }
	| { t: 'change'; id: string; path: string; op: 'created' | 'edited' | 'deleted'; added?: number; removed?: number; status: ToolStatus }
	| { t: 'sources'; id: string; query?: string; links: Array<{ url: string; title?: string }> }
	| { t: 'steer'; id: string; text: string; spoken?: boolean }
	| { t: 'notice'; id: string; text: string; tone: 'info' | 'warn' | 'recap'; at: string }
	| { t: 'compaction'; id: string; md: string | null; trigger?: 'auto' | 'manual'; preTokens?: number; postTokens?: number }
	| { t: 'shell'; id: string; command: string; stdout: string | null; stderr: string }
	| { t: 'todo'; id: string; explanation?: string; items: TodoItem[] }
	| { t: 'asked'; id: string; dismissed: boolean; questions: Array<{ header?: string; question: string; options: string[]; chosen: string[]; other?: string }> }
	| { t: 'plan'; id: string; md: string; outcome: 'approved' | 'rejected' | 'pending'; feedback?: string }
	| { t: 'diff'; id: string; unified: string; files: string[] }
	| { t: 'image'; id: string; mediaType: string; ref: string };

export interface DraftTurn {
	id: string;
	prompt: Prompt | null;
	entries: Entry[];
	/** Entry id → entry (the same objects as in `entries`). */
	byId: Map<string, Entry>;
	live: boolean;
	outcome?: Turn['outcome'];
	startedAt?: string;
	endedAt?: string;
	workedMs?: number;
	waitedMs?: number;
	/** Set when the source says how the turn ended in words (a failed Codex turn). */
	error?: string;
}

/** Facts about the session the view's chrome shows (design 05, 4.2). Only what the source said. */
export interface Facts {
	title?: string;
	cwd?: string;
	branch?: string;
	version?: string;
	/** `label`: the source's own name for the model, when it has one beside the id. */
	model?: { value: string; label?: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	effort?: { value: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	mode?: { value: string; asOf: 'live' | 'reply' | 'prompt' | 'command' };
	/** Codex: the thread settings as the server said (approvalPolicy, sandbox, reviewer). */
	codexMode?: { approvalPolicy?: string; sandbox?: string; reviewer?: string };
	context?: { used: number; window?: number; windowSource?: 'agent' | 'context-command' | 'runtime' };
	limits?: Array<{ name: string; usedPercent: number }>;
}

export const MAX_HELD_TURNS = 100;

/** The part every reducer's state has, which project() and the services read. */
export interface ConversationState {
	turns: DraftTurn[];
	byId: Map<string, DraftTurn>;
	/** Turns that fell out of the window (oldest first): `earlier` names them. */
	earlierIds: string[];
	/** Turns removed for good (rewind, resend): never come back with the same id. */
	removed: Set<string>;
	/** Unknown input by type (U29). */
	raw: Record<string, number>;
	facts: Facts;
	window: number;
}

export function emptyBase(window = MAX_HELD_TURNS): ConversationState {
	return { turns: [], byId: new Map(), earlierIds: [], removed: new Set(), raw: {}, facts: {}, window };
}

export function countRaw(s: ConversationState, key: string): void {
	s.raw[key] = (s.raw[key] ?? 0) + 1;
}

/** Tracks what one reduce call changed. */
export class Changes {
	readonly changed = new Set<string>();
	readonly removed = new Set<string>();
	touch(id: string | undefined): void {
		if (id) this.changed.add(id);
	}
	result(): { changed: string[]; removed: string[] } {
		for (const r of this.removed) this.changed.delete(r);
		return { changed: [...this.changed], removed: [...this.removed] };
	}
}

export function newTurn(s: ConversationState, ch: Changes, id: string, prompt: Prompt | null, startedAt?: string): DraftTurn {
	const t: DraftTurn = { id, prompt, entries: [], byId: new Map(), live: true, ...(startedAt ? { startedAt } : {}) };
	s.turns.push(t);
	s.byId.set(id, t);
	ch.touch(id);
	while (s.turns.length > s.window) {
		const old = s.turns.shift()!;
		s.byId.delete(old.id);
		s.earlierIds.push(old.id);
		ch.changed.delete(old.id);
	}
	return t;
}

/** Removes held turns for good (rewind). */
export function removeTurns(s: ConversationState, ch: Changes, ids: readonly string[]): void {
	if (!ids.length) return;
	const drop = new Set(ids);
	s.turns = s.turns.filter((t) => !drop.has(t.id));
	for (const id of ids) {
		s.byId.delete(id);
		s.removed.add(id);
		ch.removed.add(id);
	}
}

export function addEntry(t: DraftTurn, e: Entry): Entry {
	const had = t.byId.get(e.id);
	if (had) return had;
	t.entries.push(e);
	t.byId.set(e.id, e);
	return e;
}

export const OUTPUT_KEEP = 64 * 1024;
export function keepTail(s: string): string {
	return s.length > OUTPUT_KEEP ? s.slice(s.length - OUTPUT_KEEP) : s;
}

/** A deep copy for previews (a fork must not reach the state it came from). */
export function cloneBase<S extends ConversationState>(s: S): S {
	const turns = s.turns.map((t) => {
		const entries = t.entries.map((e) => structuredClone(e));
		return { ...t, prompt: t.prompt ? { ...t.prompt } : null, entries, byId: new Map(entries.map((e) => [e.id, e] as const)) };
	});
	return { ...s, turns, byId: new Map(turns.map((t) => [t.id, t] as const)), earlierIds: [...s.earlierIds], removed: new Set(s.removed), raw: { ...s.raw }, facts: structuredClone(s.facts) };
}
