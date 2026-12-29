// A session in protocol 3 (design 11, section 4.2): the plugin's turn model on the wire (ADR-0009, owner
// 2026-12-16). Each entry is the plugin's own `TurnEntry` with a `key`, stable within its turn, and the cuts
// the host made in it. The plugin's types live in the plugin (`native/conversation.ts`, read here through
// `@gjetr/plugin/turns`); test/v3-session.types.test.ts checks that these schemas still match them, so a
// pin move that changes the model fails `npm run check`.
//
// What is not the turn model keeps v1's shapes: the session's info (with its settings pickers), the waiting
// request, the queue's rows.
import { z } from 'zod';
import { PendingRequest, PromptRow, SessionInfo } from '@gjetr/conversation';

const Id = z.string().min(1).max(200);
const iso = z.string().max(40);

/** One string the host cut: where in the entry (or turn), and how many characters it left out. */
export const Cut3 = z.object({ path: z.array(z.union([z.string(), z.number().int().nonnegative()])).min(1).max(8), omitted: z.number().int().positive() });
const keyed = { key: Id, cuts: z.array(Cut3).max(16).optional() };

export const ToolStatus3 = z.enum(['pending', 'running', 'done', 'error', 'declined', 'unknown', 'lost']);

const textFields = { kind: z.literal('text'), messageId: z.string(), text: z.string(), phase: z.enum(['commentary', 'final']).optional() };
const toolFields = {
	kind: z.literal('tool'),
	id: Id,
	name: z.string().max(200),
	input: z.record(z.string(), z.unknown()),
	result: z.string().nullable(),
	status: ToolStatus3,
	notification: z
		.object({ taskId: z.string(), kind: z.enum(['agent', 'command', 'other']), outputFile: z.string(), at: z.string().optional(), exitCode: z.number().int().optional() })
		.nullable(),
	report: z.string().nullable(),
	continues: z.string().optional(),
	row: z.union([z.object({ kind: z.literal('command'), exitCode: z.number().int().nullable() }), z.object({ kind: z.literal('item') })]).optional(),
	startTs: iso.optional(),
	endTs: iso.optional(),
	durationMs: z.number().int().nonnegative().optional(),
};
/** A subagent's latest step: the plugin's own entry, without key or cuts (it is never patched on its own). */
const LatestTool = z.object({ ...toolFields });
const LatestText = z.object({ ...textFields });
/** What a subagent runs with, the tokens in its context, and when it was last set to work and last wrote. */
const SubagentFacts = z.object({ model: z.string().optional(), effort: z.string().optional(), tokens: z.number().int().nonnegative().optional(), startedAt: z.string().optional(), at: z.string().optional() });
const SubagentProgress = z.object({ running: z.boolean(), latest: z.union([LatestTool, LatestText]).nullable(), calls: z.number().int().nonnegative(), facts: SubagentFacts.optional() });

export const TextEntry3 = z.object({ ...keyed, ...textFields });
export const ThinkingEntry3 = z.object({ ...keyed, kind: z.literal('thinking'), messageId: z.string(), text: z.string() });
export const ToolEntry3 = z.object({ ...keyed, ...toolFields, subagent: SubagentProgress.optional() });
export const SteerEntry3 = z.object({ ...keyed, kind: z.literal('steer'), text: z.string(), spoken: z.boolean().optional() });
export const ImageEntry3 = z.object({ ...keyed, kind: z.literal('image'), id: Id, record: z.string(), index: z.number().int().nonnegative(), mediaType: z.string().max(100) });
export const CompactionEntry3 = z.object({
	...keyed,
	kind: z.literal('compaction'),
	summary: z.string(),
	trigger: z.enum(['auto', 'manual']).optional(),
	preTokens: z.number().int().optional(),
	postTokens: z.number().int().optional(),
});
export const NoticeEntry3 = z.object({ ...keyed, kind: z.literal('notice'), text: z.string(), at: z.string(), tone: z.enum(['warn', 'recap']).optional() });
export const ShellEntry3 = z.object({ ...keyed, kind: z.literal('shell'), command: z.string(), stdout: z.string().nullable(), stderr: z.string() });
export const ResumeEntry3 = z.object({
	...keyed,
	kind: z.literal('resume'),
	id: Id,
	cause: z.enum(['hook', 'notification', 'meta', 'other']),
	text: z.string(),
	ts: iso.optional(),
	endTs: iso.optional(),
});

export const Entry3 = z.discriminatedUnion('kind', [
	TextEntry3,
	ThinkingEntry3,
	ToolEntry3,
	SteerEntry3,
	ImageEntry3,
	CompactionEntry3,
	NoticeEntry3,
	ShellEntry3,
	ResumeEntry3,
]);

const turnHead = {
	/** Claude: the prompt's uuid; Codex: the turn's id. */
	id: Id,
	/** Its number from the first turn the host knows. */
	n: z.number().int().positive(),
	/** Still going. */
	live: z.boolean(),
	prompt: z.string(),
	headings: z.array(z.object({ level: z.number().int().min(1).max(6), text: z.string() })),
	outcome: z.enum(['completed', 'aborted', 'failed']).optional(),
	diff: z.string().optional(),
	ts: iso.optional(),
	endTs: iso.optional(),
	endedTs: iso.optional(),
	workedMs: z.number().int().nonnegative().optional(),
	waitedMs: z.number().int().nonnegative().optional(),
	promptFacts: z.object({ mode: z.string().optional(), spoken: z.boolean().optional() }).optional(),
	/** The host's: how many images the prompt came with, where the turn model keeps only its words (Codex). */
	promptImages: z.number().int().positive().optional(),
	/** The host's: tool calls of this turn that failed, counted over all its entries (also those cut from `entries`). */
	failedCalls: z.number().int().positive().optional(),
	/** Background work of this turn still running. */
	backgroundRunning: z.number().int().nonnegative().optional(),
	/** Cuts in the prompt or the diff. */
	cuts: z.array(Cut3).max(4).optional(),
};

export const Turn3 = z.object({ ...turnHead, entries: z.array(Entry3) });

/** A changed turn: whole, or its head, the entries set (by key), the keys dropped and the new order of keys. */
export const TurnPatch3 = z.union([
	z.object({ full: Turn3 }),
	z.object({
		id: Id,
		head: z.object(turnHead).omit({ id: true }).partial().optional(),
		set: z.array(Entry3).optional(),
		drop: z.array(Id).optional(),
		order: z.array(Id).optional(),
	}),
]);

const sessionKey = z.string().min(1).max(400);
const earlier = z.union([z.number().int().nonnegative(), z.literal('unknown')]);

/** One subagent or background command at work. */
export const Job3 = z.object({
	/** The agent's own id for it. */
	id: z.string().min(1).max(200),
	kind: z.enum(['agent', 'command']),
	title: z.string().max(300),
	/** The newest call that started or resumed it, while the host holds one: what `session.job` takes. */
	callId: Id.optional(),
	startedAt: z.string().optional(),
});
const jobs = z.array(Job3).max(40);

/** The body of a session subscription's `sub.snap`. */
export const SessionSnap3 = z.object({
	sessionKey,
	/** A rotation (`/clear`, `--resume`, a new thread): the key this one replaces. */
	replaces: sessionKey.optional(),
	addr: z.string().min(1).max(200),
	agent: z.enum(['claude-code', 'codex']),
	info: SessionInfo,
	turns: z.array(Turn3),
	earlier,
	pending: PendingRequest.nullable(),
	rows: z.array(PromptRow),
	problem: z.string().max(400).optional(),
	/** Its own turn is over though the terminal's status says `working`, for what it left running (`jobs`): a prompt starts a turn. */
	resting: z.boolean().optional(),
	/** The subagents and background commands at work. */
	jobs: jobs.optional(),
});

/** The body of a session subscription's `sub.patch`. */
export const SessionPatch3 = z.object({
	turns: z.array(TurnPatch3).optional(),
	removed: z.array(Id).optional(),
	info: SessionInfo.optional(),
	pending: PendingRequest.nullable().optional(),
	rows: z.array(PromptRow).optional(),
	earlier: earlier.optional(),
	problem: z.string().max(400).nullable().optional(),
	resting: z.boolean().optional(),
	jobs: jobs.optional(),
});

/** The answer to `session.job`: a subagent's newest turns, or the end of what a command has printed. */
export const SessionJob3 = z.object({
	running: z.boolean(),
	turns: z.array(Turn3).optional(),
	/** A subagent's own calls and facts. */
	calls: z.number().int().nonnegative().optional(),
	facts: SubagentFacts.optional(),
	text: z.string().optional(),
	/** Why there is nothing to show. */
	problem: z.string().max(400).optional(),
});

/** The answer to `session.earlier`: older turns, oldest first. */
export const SessionPage3 = z.object({ sessionKey, turns: z.array(Turn3), earlier });

export type Cut3 = z.infer<typeof Cut3>;
export type Entry3 = z.infer<typeof Entry3>;
export type Turn3 = z.infer<typeof Turn3>;
export type TurnPatch3 = z.infer<typeof TurnPatch3>;
export type SessionSnap3 = z.infer<typeof SessionSnap3>;
export type SessionPatch3 = z.infer<typeof SessionPatch3>;
export type Job3 = z.infer<typeof Job3>;
export type SessionJob3 = z.infer<typeof SessionJob3>;
export type SessionPage3 = z.infer<typeof SessionPage3>;
