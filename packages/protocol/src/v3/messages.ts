// Protocol 3's messages (design 11): the headers every side reads, and the bodies by who opens them.
//
// - The shell opens: the link (hello, welcome, error, ack, ping, pong), calls and lines, alerts, terminals,
//   usage and the device settings. Their bodies are v1's messages without `v` and `t` (section 8), so the
//   watch and the local clients keep their content.
// - The pages open: the workspace and the sessions (subscriptions, section 4) and the answers to their own
//   requests (section 5). The shell routes those by `sub` and `rid` and never parses their bodies.
import { z } from 'zod';
import * as v1 from '../messages.ts';
import { SessionAnswered, SessionCompletions, SessionImage, SessionMarkdown, TermStarted, TermWaiting } from '../messages.ts';
import { AgentPage, AgentScreen } from './agent.ts';
import { AgentReceipt } from './receipt.ts';
import { SessionJob3, SessionPage3, SessionPatch3, SessionSnap3 } from './session.ts';

export const PROTOCOL_3 = 3;
/**
 * The WebSocket subprotocol that selects protocol 3; the host refuses a socket without it (v1 is retired, #37).
 * It keeps the name from before the rename (gjetr-live → gjetr): it is a wire constant that every client (this
 * package, Android's Wire3, iOS's Wire3, the Obsidian plugin) sends, and a new protocol takes a new name.
 */
export const SUBPROTOCOL_3 = 'gjetr-live.3';

export const CAPS = ['calls', 'alerts', 'subs', 'term', 'usage', 'park', 'session-markdown', 'hc-pipe', 'z.deflate-raw', 'voice'] as const;
export type Cap = (typeof CAPS)[number];

/** Close codes (the relay's where they mean the same). */
export const CLOSE = { normal: 1000, notPaired: 4001, shuttingDown: 4020, tooMany: 4029, replaced: 4030, protocolError: 4400 } as const;

export const MAX_SUBS = 16;
export const MAX_SESSION_SUBS = 8;

const id = z.string().min(1).max(200);
const subId = z.number().int().min(1).max(65535);
const epoch = z.string().min(1).max(64);
const rev = z.number().int().nonnegative();

// ---------- headers (what every side reads) ----------

export const SubHeader = z.object({ t: z.literal('sub'), sub: subId, epoch: epoch.optional(), rev: rev.optional() });
export const UnsubHeader = z.object({ t: z.literal('unsub'), sub: subId });
export const SnapHeader = z.object({ t: z.literal('sub.snap'), sub: subId, epoch, rev });
export const PatchHeader = z.object({ t: z.literal('sub.patch'), sub: subId, epoch, rev });
export const SubEventHeader = z.object({ t: z.literal('sub.event'), sub: subId });
export const SubEndCode = z.enum(['no-session', 'exited', 'switched', 'unknown-terminal', 'too-many', 'unsupported', 'host']);
export type SubEndCode = z.infer<typeof SubEndCode>;
export const SubEndHeader = z.object({ t: z.literal('sub.end'), sub: subId, code: SubEndCode });
export const ReqHeader = z.object({ t: z.literal('req'), rid: id });
export const RepHeader = z.object({ t: z.literal('rep'), rid: id, code: z.string().min(1).max(60).optional() });

// ---------- what a subscription follows ----------

export const What = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('workspace') }),
	z.object({ kind: z.literal('session'), addr: z.string().min(1).max(200) }),
	z.object({ kind: z.literal('alerts') }),
]);
export type What = z.infer<typeof What>;

/** The canonical text of a `sub` body: these keys, this order, no spaces. The shell keys its store by it. */
export function whatText(w: What): string {
	switch (w.kind) {
		case 'workspace':
			return '{"kind":"workspace"}';
		case 'alerts':
			return '{"kind":"alerts"}';
		case 'session':
			return `{"kind":"session","addr":${JSON.stringify(w.addr)}}`;
	}
}

// ---------- the link ----------

export const HelloBody = z.object({
	/** The device's token (until Noise, step 3). */
	token: z.string().min(1).max(400),
	device: z.object({ kind: v1.DeviceKind, name: z.string().max(100) }),
	app: z.object({ name: z.string().max(100), version: z.string().max(100) }),
	caps: z.array(z.string().min(1).max(40)).max(16),
	/** What the client held when the link dropped: their first answers come right behind `welcome`. */
	subs: z.array(z.object({ sub: subId, what: What, epoch: epoch.optional(), rev: rev.optional() })).max(MAX_SUBS).optional(),
});
export const WelcomeBody = v1.Welcome.omit({ v: true, t: true, features: true, protocol: true }).extend({ caps: z.array(z.string().min(1).max(40)).max(16) });
export const ErrorBody = v1.ErrorMsg.omit({ v: true, t: true });
export const AckBody = v1.Ack.omit({ v: true, t: true });

// ---------- alerts (section 6) ----------

const alertBase = {
	/** Made from what it is about: the same alert keeps its id across a host restart. */
	id: z.string().min(1).max(500),
	at: z.string().max(40),
};
const agentFacts = {
	addr: z.string().min(1).max(200),
	machine: z.string().max(100),
	agent: z.string().max(40).optional(),
	name: z.string().max(300),
	where: z.string().max(300).optional(),
	lineId: id.optional(),
	/** The agent that started this one (a worker): the gate may leave it out. */
	parent: z.string().max(200).optional(),
};
const request = z.object({ id: z.string().min(1).max(300), kind: z.string().max(40), summary: z.string().max(400).optional(), decidable: z.boolean() });
export const Alert = z.discriminatedUnion('kind', [
	// `request` is missing when the host has not read the agent's session (nobody had it open): the alert
	// then has no actions, and its id is the hc block's (`p:<addr>:<turn>:<status ms>`).
	z.object({ ...alertBase, ...agentFacts, kind: z.literal('permission'), request: request.optional(), actions: z.array(z.enum(['approve', 'deny'])).max(4) }),
	z.object({ ...alertBase, ...agentFacts, kind: z.literal('question'), request }),
	z.object({ ...alertBase, ...agentFacts, kind: z.literal('done'), turnId: id.optional(), last: z.string().max(400).optional() }),
	z.object({ ...alertBase, ...agentFacts, kind: z.literal('error'), message: z.string().max(400).optional() }),
	z.object({ ...alertBase, kind: z.literal('machine-down'), machine: z.string().max(100), why: z.string().max(400).optional() }),
]);
export type Alert = z.infer<typeof Alert>;
export const AlertsBody = z.object({
	alerts: z.array(Alert).max(200),
	summary: z.object({
		needs: z.number().int().nonnegative(),
		done: z.number().int().nonnegative(),
		working: z.number().int().nonnegative(),
		machines: z.array(z.object({ name: z.string(), state: v1.Machine.shape.state })),
	}),
});
export type AlertsBody = z.infer<typeof AlertsBody>;

// ---------- the workspace (section 4.1): v1's content, rev in the header ----------

export const WorkspaceSnap = v1.Workspace.omit({ v: true, t: true, rev: true });
export const WorkspacePatchBody = v1.WorkspacePatch.omit({ v: true, t: true, rev: true });

export const SubEndBody = z.object({ message: z.string().max(400).optional() });

// ---------- the terminal's facts (section 8) ----------

export const TermInfo = z.object({
	addr: z.string().min(1).max(200),
	/** The terminal is there (false: it ended; a stream to it can attach again when it is back). */
	live: z.boolean(),
	name: z.string().max(300),
	machine: z.string().max(100),
	where: z.string().max(300).optional(),
	agent: z.string().max(40).optional(),
	attention: v1.Attention,
	cols: z.number().int().positive().optional(),
	rows: z.number().int().positive().optional(),
	/** An agent (hc reported a status or knows it), not a plain shell. */
	isAgent: z.boolean().optional(),
	/** The session view is offered for it (design 05, 4.5), and why not when the agent is known. */
	session: z.enum(['claude-code', 'codex']).optional(),
	sessionWhy: z.string().max(300).optional(),
	/** The line it can be called on. */
	lineId: z.string().min(1).max(200).optional(),
	cwd: z.string().max(1000).optional(),
	/** The agent reported an error (its attention is then blocked). */
	error: z.literal(true).optional(),
	/** It ended, and its line lives on in this terminal (a Codex's server terminal, then its TUI). */
	movedTo: z.string().min(1).max(200).optional(),
});
export const TermWatch = z.object({ addr: z.string().min(1).max(200), on: z.boolean() });

// ---------- the pages' requests (section 5): v1's without `v` and `reqId` ----------

export const PageRequest = z.discriminatedUnion('t', [
	v1.SessionPrompt.omit({ v: true, reqId: true }),
	v1.SessionQueue.omit({ v: true, reqId: true }),
	v1.SessionAnswer.omit({ v: true, reqId: true }),
	v1.SessionInterrupt.omit({ v: true, reqId: true }),
	v1.SessionSetting.omit({ v: true, reqId: true }),
	v1.SessionEarlier.omit({ v: true, reqId: true }),
	v1.SessionComplete.omit({ v: true, reqId: true }),
	v1.SessionItem.omit({ v: true, reqId: true }),
	v1.SessionReadMarkdown.omit({ v: true, reqId: true }),
	v1.SessionJob.omit({ v: true, reqId: true }),
	// The shell's, for the image URLs it serves the page (ADR-0018).
	v1.SessionReadImage.omit({ v: true, reqId: true }),
	v1.TermMark.omit({ v: true, reqId: true }),
	v1.TermStart.omit({ v: true, reqId: true }),
	v1.TermStop.omit({ v: true, reqId: true }),
	// The CLI's `pending` and `answer` (the Chief of Staff reads and answers through them).
	v1.TermPending.omit({ v: true, reqId: true }),
	v1.TermAnswer.omit({ v: true, reqId: true }),
	// By a terminal's address, for a client that follows no session.
	v1.AgentRead.omit({ v: true, reqId: true }),
	v1.AgentScreenRequest.omit({ v: true, reqId: true }),
	v1.AgentSend.omit({ v: true, reqId: true }),
	v1.AgentReceiptRequest.omit({ v: true, reqId: true }),
]);
export type PageRequest = z.infer<typeof PageRequest>;

/** Answers by request: what `rep` carries when it went well. A failed request's `rep` has `code` and `{message}`. */
export const RepBodies = {
	'session.answer': SessionAnswered.omit({ v: true, t: true, reqId: true }),
	'session.earlier': SessionPage3,
	'session.complete': SessionCompletions.omit({ v: true, t: true, reqId: true }),
	'session.readMarkdown': SessionMarkdown.omit({ v: true, t: true, reqId: true }),
	'session.readImage': SessionImage.omit({ v: true, t: true, reqId: true }),
	'session.job': SessionJob3,
	'term.start': TermStarted.omit({ v: true, t: true, reqId: true }),
	'term.pending': TermWaiting.omit({ v: true, t: true, reqId: true }),
	'term.answer': SessionAnswered.omit({ v: true, t: true, reqId: true }),
	'agent.read': AgentPage,
	'agent.screen': AgentScreen,
	'agent.send': AgentReceipt,
	'agent.receipt': AgentReceipt,
} as const;
export const RepOk = z.object({});
export const RepError = z.object({
	message: z.string().max(4000),
	/** `term.start` for a folder's name that the host knows none or several of: the folders to choose from. */
	folders: z.array(z.string().max(4096)).max(50).optional(),
});

// ---------- shell-opened v1 content (section 8) ----------

/** v1 messages the shell opens, by name; the body is the message without `v` and `t`. */
export const SHELL_FROM_HOST = {
	snapshot: v1.SnapshotMsg,
	lines: v1.Lines,
	'call.accepted': v1.CallAccepted,
	'call.rejected': v1.CallRejected,
	'call.ended': v1.CallEnded,
	'call.parked': v1.CallParked,
	'call.wake': v1.CallWake,
	'call.resumed': v1.CallResumed,
	event: v1.EventMsg,
	'line.screen': v1.LineScreen,
	'line.history': v1.LineHistory,
	'term.attached': v1.TermAttached,
	'term.closed': v1.TermClosed,
	usage: v1.Usage,
	'host.settings': v1.HostSettings,
	'host.theme': v1.HostTheme,
	'claude.hook.state': v1.ClaudeHookState,
	'session.answered': v1.SessionAnswered,
} as const;
export const SHELL_FROM_CLIENT = {
	'call.start': v1.CallStart,
	'call.state': v1.CallStateMsg,
	'call.end': v1.CallEnd,
	'call.resume': v1.CallResume,
	'line.send': v1.LineSend,
	'line.read': v1.LineRead,
	'line.history': v1.LineHistoryRequest,
	'line.heard': v1.LineHeard,
	sync: v1.Sync,
	'term.looking': v1.TermLooking,
	'term.attach': v1.TermAttach,
	'term.detach': v1.TermDetach,
	'term.decide': v1.TermDecide,
	'host.setting': v1.HostSetting,
	'claude.hook': v1.ClaudeHook,
	'ui.focus': v1.UiFocus,
} as const;

/** The body schema of a shell-opened message `t` from the host, or null for one the shell passes on or does not know. */
export function shellBodyFromHost(t: string): z.ZodType | null {
	if (t === 'welcome') return WelcomeBody;
	if (t === 'error') return ErrorBody;
	if (t === 'ack') return AckBody;
	if (t === 'term.info') return TermInfo;
	const s = (SHELL_FROM_HOST as Record<string, z.ZodObject>)[t];
	return s ? s.omit({ v: true, t: true } as never) : null;
}

export function shellBodyFromClient(t: string): z.ZodType | null {
	if (t === 'hello') return HelloBody;
	if (t === 'term.watch') return TermWatch;
	const s = (SHELL_FROM_CLIENT as Record<string, z.ZodObject>)[t];
	return s ? s.omit({ v: true, t: true } as never) : null;
}

/** The body of a subscription message, by what it follows; the pages call this, the shell never does. */
export function subBody(what: What, t: 'sub.snap' | 'sub.patch'): z.ZodType {
	switch (what.kind) {
		case 'workspace':
			return t === 'sub.snap' ? WorkspaceSnap : WorkspacePatchBody;
		case 'session':
			return t === 'sub.snap' ? SessionSnap3 : SessionPatch3;
		case 'alerts':
			return AlertsBody;
	}
}

