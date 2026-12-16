// The draft of a conversation (design 05, 5.2): agent-neutral turns of entries, as the host holds a
// session between its source and the wire. The host fills it from the plugin's turn model
// (apps/host/src/session/fromPlugin.ts); `project()` turns it into the wire model. The draft keeps no
// wire limits, groups or keys of groups, only what the source said, in order. It goes when the wire
// carries the plugin's model itself (protocol 3).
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

/** A session as the host holds it: what project() and the services read. */
export interface ConversationState {
	turns: DraftTurn[];
	byId: Map<string, DraftTurn>;
	/** Turns of the session that are not held (oldest first): `earlier` counts them. */
	earlierIds: string[];
	/** Input that renders nothing, counted by type (U29). */
	raw: Record<string, number>;
	facts: Facts;
}

export function emptyBase(): ConversationState {
	return { turns: [], byId: new Map(), earlierIds: [], raw: {}, facts: {} };
}
