// The session view's model (design 05, 4): what the host sends the phone for one conversation.
// The host reads the agent's source (a Claude transcript, a Codex thread), reduces it to turns and
// sends this finished model; the phone draws it and parses nothing. Kotlin `:core` mirrors these
// shapes by hand and is checked against the same fixtures (fixtures/session, fixtures/protocol).
//
// The thread schema is closed (it is our own contract); the source schemas are open.
import { z } from 'zod';

const Id = z.string().min(1).max(200);
/** GitHub-flavoured Markdown, already cut (design 05, 4.7). */
const Md = z.string();
/** Characters cut off. Absent: nothing was cut. */
export const Cut = z.object({ omitted: z.number().int().positive() });
const cut = Cut.optional();

export const ToolKind = z.enum(['read', 'search', 'edit', 'write', 'command', 'web', 'agent', 'todo', 'question', 'mcp', 'other']);
export const ToolStatus = z.enum(['pending', 'running', 'done', 'error', 'declined', 'unknown', 'lost']);

export const ToolCall = z.object({
	id: Id,
	kind: ToolKind,
	/** The agent's tool name: 'Bash', 'commandExecution', ... */
	name: z.string().max(200),
	/** One line: the command, the path, the query. */
	title: z.string().max(300),
	status: ToolStatus,
	exitCode: z.number().int().optional(),
	durationMs: z.number().int().optional(),
	/** The tail, at most 2 KiB (U44). */
	output: z.string().optional(),
	outputCut: cut,
	/** Only kind 'other': JSON, at most 2 KiB. */
	raw: z.string().optional(),
	/** Codex: the call this one continues. */
	continues: Id.optional(),
	subagent: z
		.object({
			label: z.string(),
			running: z.boolean(),
			calls: z.number().int(),
			latest: z.string().max(160).optional(),
			reportMd: Md.optional(),
			reportCut: cut,
		})
		.optional(),
});

/** Stable within the turn (U42): grows, splits and merges never change it. */
const base = { key: Id };
export const Heading = z.object({ level: z.number().int().min(1).max(6), text: z.string() });
export const TodoItem = z.object({ text: z.string(), status: z.enum(['pending', 'in_progress', 'completed']) });

export const TextItem = z.object({ ...base, t: z.literal('text'), md: Md, cut, phase: z.enum(['commentary', 'final']).optional(), headings: z.array(Heading).optional() });
/** md null: there is thinking, but it is empty or encrypted. */
export const ThinkingItem = z.object({ ...base, t: z.literal('thinking'), md: Md.nullable(), seconds: z.number().optional() });
export const ToolsItem = z.object({
	...base,
	t: z.literal('tools'),
	state: z.enum(['running', 'waiting', 'settled']),
	counts: z.partialRecord(ToolKind, z.number().int()),
	failed: z.number().int(),
	durationMs: z.number().int().optional(),
	calls: z.array(ToolCall).max(200),
	/** Calls left out past 200. */
	more: z.number().int().optional(),
});
export const ChangeItem = z.object({
	...base,
	t: z.literal('change'),
	path: z.string(),
	op: z.enum(['created', 'edited', 'deleted']),
	added: z.number().int().optional(),
	removed: z.number().int().optional(),
	status: ToolStatus,
});
export const SourcesItem = z.object({
	...base,
	t: z.literal('sources'),
	query: z.string().optional(),
	links: z.array(z.object({ url: z.string().url(), title: z.string().optional() })).max(20),
});
export const SteerItem = z.object({ ...base, t: z.literal('steer'), text: z.string(), cut, spoken: z.boolean().optional() });
export const NoticeItem = z.object({ ...base, t: z.literal('notice'), text: z.string().max(4000), tone: z.enum(['info', 'warn', 'recap']), at: z.string() });
export const CompactionItem = z.object({
	...base,
	t: z.literal('compaction'),
	md: Md.nullable(),
	trigger: z.enum(['auto', 'manual']).optional(),
	preTokens: z.number().int().optional(),
	postTokens: z.number().int().optional(),
});
export const ShellItem = z.object({ ...base, t: z.literal('shell'), command: z.string(), stdout: z.string().nullable(), stderr: z.string(), cut });
export const TodoBlock = z.object({ ...base, t: z.literal('todo'), explanation: z.string().optional(), items: z.array(TodoItem).max(100) });
/** An answered AskUserQuestion. */
export const AskedItem = z.object({
	...base,
	t: z.literal('asked'),
	dismissed: z.boolean(),
	questions: z.array(
		z.object({ header: z.string().optional(), question: z.string(), options: z.array(z.string()), chosen: z.array(z.string()), other: z.string().optional() }),
	),
});
export const PlanItem = z.object({ ...base, t: z.literal('plan'), md: Md, cut, outcome: z.enum(['approved', 'rejected', 'pending']), feedback: z.string().optional() });
export const DiffItem = z.object({ ...base, t: z.literal('diff'), unified: z.string(), cut, files: z.array(z.string()).max(200) });
/** The bytes come with session.item in phase 3. */
export const ImageItem = z.object({ ...base, t: z.literal('image'), mediaType: z.string(), ref: Id });

export const Item = z.discriminatedUnion('t', [
	TextItem, ThinkingItem, ToolsItem, ChangeItem, SourcesItem, SteerItem, NoticeItem, CompactionItem, ShellItem, TodoBlock, AskedItem, PlanItem, DiffItem, ImageItem,
]);

export const Prompt = z.object({
	text: z.string(),
	cut,
	/** Came by voice (Codex realtime delegation, U67). */
	spoken: z.boolean().optional(),
	/** Claude permission mode at the prompt, e.g. 'plan'. */
	mode: z.string().optional(),
	images: z.number().int().optional(),
});

export const Turn = z.object({
	/** Claude: the prompt's uuid; Codex: the turn's id. */
	id: Id,
	/** Turn number from the first turn the host knows. */
	n: z.number().int().positive(),
	/** null: a turn without a prompt (the session began mid-way, a resumed agent). */
	prompt: Prompt.nullable(),
	items: z.array(Item),
	/** The turn is still going. */
	live: z.boolean(),
	outcome: z.enum(['completed', 'aborted', 'failed']).optional(),
	startedAt: z.string().optional(),
	endedAt: z.string().optional(),
	/** Claude turn_duration; Codex from its timestamps. */
	workedMs: z.number().int().optional(),
	waitedMs: z.number().int().optional(),
	backgroundRunning: z.number().int().optional(),
});

/** One step of a turn's change. `set` replaces items by key and adds new ones; `order` is the turn's full key order after it. */
export const TurnPatch = z.union([
	z.object({ full: Turn }),
	z.object({
		id: Id,
		head: Turn.omit({ id: true, items: true }).partial().optional(),
		set: z.array(Item).optional(),
		drop: z.array(Id).optional(),
		order: z.array(Id).optional(),
	}),
]);

// ---------- 4.2 session and its info ----------

export const Choice = z.object({ id: z.string(), label: z.string(), description: z.string().optional() });
export const Picker = z.object({
	current: Choice.nullable(),
	/** Where the value came from (U86). */
	asOf: z.enum(['live', 'reply', 'prompt', 'command']).optional(),
	options: z.array(Choice).max(40),
	scopes: z.array(z.enum(['session', 'default'])),
	enabled: z.boolean(),
	/** Why it is off: "Changeable later". */
	why: z.string().optional(),
	/** Choice id → the confirmation to ask first (Full access). */
	confirm: z.record(z.string(), z.string()).optional(),
});

export const SessionInfo = z.object({
	agent: z.enum(['claude-code', 'codex']),
	agentVersion: z.string().optional(),
	/** ai-title / custom-title / thread name. */
	title: z.string().optional(),
	cwd: z.string(),
	branch: z.string().optional(),
	model: Picker,
	/** null: the model has no effort. */
	effort: Picker.nullable(),
	mode: Picker,
	context: z
		.object({
			used: z.number().int(),
			window: z.number().int().optional(),
			windowSource: z.enum(['agent', 'context-command', 'runtime']).optional(),
			/** Autocompact buffer, when known. */
			buffer: z.number().int().optional(),
			/** U85: amber from 80 % of (window − buffer). */
			warn: z.boolean(),
		})
		.optional(),
	/** The breakdown Claude last printed for `/context`, as it words it. `id` tells one from the next. */
	contextReport: z
		.object({
			id: z.string().min(1).max(200),
			model: z.string().max(200),
			used: z.string().max(40),
			window: z.string().max(40),
			percent: z.string().max(40),
			categories: z.array(z.object({ name: z.string().max(200), tokens: z.string().max(40), share: z.string().max(40) })).max(40),
		})
		.optional(),
	/** Codex rate limits. A client that knows `usage` ignores them when `account` is present. */
	limits: z.array(z.object({ name: z.string(), usedPercent: z.number() })).optional(),
	/** Design 10: the account this session runs on (an id in `usage.accounts`), when the host knows it. */
	account: z.string().min(1).max(200).optional(),
	/** Lines the reducer did not know, by type (U29). */
	diag: z.object({ raw: z.record(z.string(), z.number().int()), sourceVersion: z.string().optional() }).optional(),
});

// ---------- 4.3 the waiting request and answers ----------

export const Answerable = z.object({
	/** yes: answer from here now; later: in phase 3; terminal: never from here. */
	now: z.enum(['yes', 'terminal', 'later']),
	why: z.string().optional(),
	/** false when "Require a tap to approve" is on. */
	voice: z.boolean(),
});
export const PermitOption = z.enum(['allow', 'allow-always', 'deny']);
/**
 * A command approval's answer. acceptWithExecpolicyAmendment: "Always allow", the amendment Codex
 * proposed goes into its exec policy (0.174 writes a prefix_rule to $CODEX_HOME/rules/default.rules);
 * the host sends Codex's own tagged value, never one from the client. decline: no, and the turn goes
 * on; cancel: no, and the turn stops (deny's fallback when decline is not there).
 */
export const CodexDecision = z.enum(['accept', 'acceptForSession', 'acceptWithExecpolicyAmendment', 'decline', 'cancel']);

export const QuestionRequest = z.object({
	kind: z.literal('question'),
	id: Id,
	answerable: Answerable,
	questions: z.array(
		z.object({
			header: z.string().optional(),
			question: z.string(),
			multiSelect: z.boolean(),
			options: z.array(z.object({ label: z.string(), description: z.string().optional(), recommended: z.boolean().optional() })),
		}),
	),
	allowOther: z.boolean(),
});
export const PermissionRequest = z.object({
	kind: z.literal('permission'),
	id: Id,
	answerable: Answerable,
	tool: z.string(),
	title: z.string(),
	command: z.string().optional(),
	path: z.string().optional(),
	body: z.string().optional(),
	bodyCut: cut,
	reason: z.string().optional(),
	options: z.array(z.object({ id: PermitOption, label: z.string() })),
});
export const PlanRequest = z.object({ kind: z.literal('plan'), id: Id, answerable: Answerable, md: Md, cut, slug: z.string().optional() });
export const TrustRequest = z.object({ kind: z.literal('trust'), id: Id, answerable: Answerable, folder: z.string() });
export const CodexCommandRequest = z.object({
	kind: z.literal('codex-command'),
	id: Id,
	answerable: Answerable,
	command: z.string(),
	cwd: z.string(),
	reason: z.string().optional(),
	decisions: z.array(CodexDecision),
	/** What "Always allow" (acceptWithExecpolicyAmendment) allows from now on: the command prefix Codex adds to its policy. */
	amendment: z.string().optional(),
	/** open: answerable; sent: our answer went, no word back yet; uncertain: the link fell after sending; carried: delivered again after a reconnect. */
	state: z.enum(['open', 'sent', 'uncertain', 'carried']),
});
export const OtherRequest = z.object({ kind: z.literal('other'), id: Id, answerable: Answerable, label: z.string(), msg: z.string().optional() });

export const PendingRequest = z.discriminatedUnion('kind', [QuestionRequest, PermissionRequest, PlanRequest, TrustRequest, CodexCommandRequest, OtherRequest]);
export const RequestKind = z.enum(['question', 'permission', 'plan', 'trust', 'codex-command', 'other']);

export const WaitingAnswer = z.discriminatedUnion('t', [
	z.object({ t: z.literal('choose'), answers: z.array(z.object({ chosen: z.array(z.string()), other: z.string().optional() })) }),
	z.object({ t: z.literal('permit'), option: PermitOption, feedback: z.string().optional() }),
	z.object({ t: z.literal('plan'), decision: z.enum(['approve', 'approve-auto', 'revise']), feedback: z.string().optional() }),
	z.object({ t: z.literal('trust') }),
	z.object({ t: z.literal('codex'), decision: CodexDecision }),
	/** Esc on a question. */
	z.object({ t: z.literal('dismiss') }),
]);

// ---------- 4.4 the session's rows ----------

export const PromptRow = z.object({
	promptId: Id,
	text: z.string(),
	cut,
	/**
	 * sending/sent: the ADR-0003 row until the words land; unconfirmed: Codex gave no receipt (U71);
	 * failed: with error; queued: the host's queue (phase 3); in-agent: Claude's own queue (U111), no actions.
	 */
	state: z.enum(['sending', 'sent', 'unconfirmed', 'failed', 'queued', 'in-agent']),
	error: z.string().optional(),
	/** Who sent it: 'voice', 'cos' or a device name. */
	by: z.string().optional(),
	at: z.string(),
});

export type Cut = z.infer<typeof Cut>;
export type ToolKind = z.infer<typeof ToolKind>;
export type ToolStatus = z.infer<typeof ToolStatus>;
export type ToolCall = z.infer<typeof ToolCall>;
export type Item = z.infer<typeof Item>;
export type ItemOf<T extends Item['t']> = Extract<Item, { t: T }>;
export type Prompt = z.infer<typeof Prompt>;
export type Turn = z.infer<typeof Turn>;
export type TurnPatch = z.infer<typeof TurnPatch>;
export type Choice = z.infer<typeof Choice>;
export type Picker = z.infer<typeof Picker>;
export type SessionInfo = z.infer<typeof SessionInfo>;
export type Answerable = z.infer<typeof Answerable>;
export type PendingRequest = z.infer<typeof PendingRequest>;
export type RequestKind = z.infer<typeof RequestKind>;
export type WaitingAnswer = z.infer<typeof WaitingAnswer>;
export type PermitOption = z.infer<typeof PermitOption>;
export type CodexDecision = z.infer<typeof CodexDecision>;
export type PromptRow = z.infer<typeof PromptRow>;
export type TodoItem = z.infer<typeof TodoItem>;
export type Heading = z.infer<typeof Heading>;
