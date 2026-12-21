// Wire protocol v1 between host and clients (design 02, chapter 5).
// JSON text messages. Every message has `v: 1` and `t`. Unknown `t` and unknown fields are
// ignored by receivers, so additions do not bump the version.
import { z } from 'zod';
import { Cut, PendingRequest, PromptRow, RequestKind, SessionInfo, Turn, TurnPatch, WaitingAnswer } from '@gjetr/conversation';
import { AgentReceipt } from './v3/receipt.ts';

export const PROTOCOL = 1;
export const MAX_MESSAGE_BYTES = 256 * 1024;
export const MAX_SDP_BYTES = 64 * 1024;

const sdp = z.string().min(1).max(MAX_SDP_BYTES);
const id = z.string().min(1).max(200);

export const MediaPlan = z.object({ kind: z.literal('webrtc'), dataChannels: z.array(z.string()) });
export const MediaOffer = z.object({ kind: z.literal('webrtc'), sdp });
export const MediaAnswer = z.object({ kind: z.literal('webrtc'), sdp });
export const MediaState = z.enum(['connecting', 'connected', 'disconnected', 'failed', 'closed']);
export const DeviceKind = z.enum(['phone', 'watch', 'local', 'mod', 'cli']);
export const Device = z.object({ id, kind: DeviceKind, name: z.string() });

export const LineInfo = z.object({
	id,
	kind: z.enum(['cos', 'session', 'test']),
	title: z.string(),
	subtitle: z.string().optional(),
	state: z.enum(['idle', 'working', 'offline']),
	unheard: z.number().int().nonnegative(),
	/** True for CoS; clients put pinned lines on top. */
	pinned: z.boolean().optional(),
	/** The hc machine; for terminals on the host's own machine, the host's name (welcome.host.name). */
	machine: z.string().optional(),
	/** Finer than state: waiting = needs the user (dialog, question, blocked send); done = turn ended, not seen since. */
	activity: z.enum(['waiting', 'working', 'done', 'idle']).optional(),
	/** 'claude-code' | 'codex' | ... */
	agent: z.string().optional(),
	/** hc's one-line summary of the terminal. */
	where: z.string().optional(),
	cwd: z.string().optional(),
	/** ISO time `activity` last changed (sorting within a group). */
	changedAt: z.string().optional(),
});
export const CallInfo = z.object({
	callId: id,
	lineId: id,
	deviceId: id,
	state: z.enum(['connecting', 'active', 'ending']),
	since: z.string(),
});
export const Snapshot = z.object({ lines: z.array(LineInfo), calls: z.array(CallInfo) });

export const DelegationState = z.enum(['sent', 'working', 'done', 'question', 'failed', 'cancelled']);
/**
 * What the target says it did, from the tag CoS opens its answer with ([sent], [started], [done],
 * [checked], [waiting], [failed]; the host strips it from the text). Only on final results, and only when the target reports one:
 * `sent` is a prompt delivered to a session, not work done; `checked` looked without acting;
 * `waiting` waits on the user. Clients treat a value they do not know as absent.
 */
export const DelegationOutcome = z.enum(['sent', 'started', 'done', 'checked', 'waiting', 'failed']);
export const LineEvent = z.discriminatedUnion('type', [
	z.object({ type: z.literal('transcript'), role: z.enum(['user', 'assistant']), text: z.string(), final: z.boolean() }),
	z.object({ type: z.literal('delegation'), delegationId: id, state: DelegationState, text: z.string().optional(), outcome: DelegationOutcome.optional() }),
	z.object({ type: z.literal('attention'), kind: z.literal('result-waiting'), text: z.string(), delegationId: id.optional() }),
]);

/** One entry of a line's message log (`line.history`). said = the user (transcript), heard = the voice, result = answer from CoS/session. */
export const HistoryItem = z.object({
	at: z.string(),
	kind: z.enum(['said', 'heard', 'result', 'delegation']),
	text: z.string(),
	delegationId: id.optional(),
	/** Only on results: not heard yet. */
	unheard: z.boolean().optional(),
	/** Only on results: what the target says it did (see DelegationOutcome). */
	outcome: DelegationOutcome.optional(),
});

// ---------- design 04: the herdr client (workspace, terminals) ----------

/**
 * Opt-in features (design 04, 4.1). A client asks for them in `hello.features`; the host answers
 * with those it turned on in `welcome.features`. Known: workspace, term (phase 1), session, ui (later),
 * park (design 06: the client can be parked, `call.parked` … `call.resumed`), session-markdown, and usage
 * (design 10: the host sends `usage`). Unknown names are allowed on the wire and simply not turned on.
 */
export const FEATURES = ['workspace', 'term', 'session', 'ui', 'park', 'session-markdown', 'usage'] as const;
export type Feature = (typeof FEATURES)[number];
const featureList = z.array(z.string().min(1).max(40)).max(16);

const addr = z.string().min(1).max(200);
const count = z.number().int().nonnegative();
const u16 = z.number().int().min(1).max(65535);

export const Machine = z.object({
	name: z.string(),
	state: z.enum(['local', 'connected', 'unreachable']),
	why: z.string().optional(),
});
/** A tab of a space. `name` '' means the user gave none: show its 1-based position. */
export const Tab = z.object({ id: z.string(), name: z.string(), terminals: z.array(addr) });
export const Space = z.object({ id: z.string(), name: z.string(), folder: z.string(), tabs: z.array(Tab) });
export const Attention = z.enum(['blocked', 'done', 'working', 'idle']);
export const Term = z.object({
	/** 't7' | 'mac/t7', as seen from the host's core. */
	addr,
	/** The host's name (welcome.host.name) for local terminals. */
	machine: z.string(),
	name: z.string().optional(),
	title: z.string().optional(),
	/** hc: 'claude-code' | 'codex' | 'bash' | ... */
	agent: z.string().optional(),
	/** Reported a status (hc `reported`) or is a known agent. */
	isAgent: z.boolean(),
	cwd: z.string(),
	where: z.string().optional(),
	parent: z.string().optional(),
	/** From `herdr.space` and the herdr-app layout. */
	spaceId: z.string().optional(),
	tabId: z.string().optional(),
	/** hc's OSC 7501 root status, as reported. */
	status: z.object({ state: z.string(), kind: z.string().optional(), msg: z.string().optional() }).optional(),
	/** blocked|error → blocked; working → working; else done while turn > seenTurn, idle when not (labels.md). */
	attention: Attention,
	turn: count,
	seenTurn: count.optional(),
	pinned: z.boolean(),
	/** ISO time of hc's last status change (status_ms). */
	statusAt: z.string().optional(),
	/** = LineInfo.id when it can be called. */
	lineId: id.optional(),
	/** The session view (The native view) is offered, for this agent (design 05, 4.5). */
	session: z.enum(['claude-code', 'codex']).optional(),
	/** Why the session view is not offered, when the agent is known. */
	sessionWhy: z.string().max(400).optional(),
	/** The agent waits on a request (design 05, 4.8). decidable: approve/deny can answer it from here (term.decide). */
	request: z.object({ id: z.string().min(1).max(300), kind: RequestKind, summary: z.string().max(400), decidable: z.boolean() }).optional(),
	size: z.object({ cols: count, rows: count }).optional(),
	/** Design 10: the account (an id in `usage.accounts`) of an agent on the host's own machine whose login is known. */
	account: id.optional(),
	/**
	 * When its last turn ended (ISO), only where that is known: the host saw it stop working, hc says `done`, or
	 * its conversation says so. `statusAt` is not that: it is when the state it is in now began.
	 */
	lastTurnEndedAt: z.string().optional(),
	/** What asked for it, when a client said (`term.start`'s `origin`). */
	origin: z.string().max(100).optional(),
	/** Prompts the host's queue holds for it; absent when none. */
	heldMessages: count.optional(),
});

/** Binary frames (design 04, 4.4): `[streamId u32 LE][kind u8][payload]` on the same WebSocket. */
export const TermFrameKind = { Data: 0, Credit: 1, Resize: 3, Focus: 4, AutomaticInput: 6 } as const;
/** DATA from the host is cut into pieces of at most this many bytes. */
export const MAX_TERM_DATA = 64 * 1024;
export const MAX_TERM_STREAMS = 4;
export const TERM_HISTORY_DEFAULT = 2000;
export const TERM_HISTORY_MAX = 10_000;

export const RejectCode = z.enum([
	'busy', 'unknown-line', 'provider-unavailable', 'not-logged-in', 'too-old', 'quota', 'bad-media', 'no-answer', 'internal',
]);
export const EndReason = z.enum(['hangup', 'idle', 'taken-over', 'link-lost', 'provider-closed', 'error']);

const m = <T extends string, S extends z.ZodRawShape>(t: T, shape: S) =>
	z.object({ v: z.literal(PROTOCOL), t: z.literal(t), ...shape });

// Client → host
export const Hello = m('hello', {
	protocols: z.array(z.number().int()).min(1),
	app: z.object({ name: z.string(), version: z.string() }),
	/** Features the client asks for (FEATURES). The watch asks for none. */
	features: featureList.optional(),
});
export const Sync = m('sync', {});
export const CallStart = m('call.start', { callId: id, lineId: id, media: MediaOffer });
/**
 * `trace`: the type of an event the voice provider sent the client on its data channel (and the
 * role of a turn), e.g. `turn.created assistant`. For the host's journal only; never any text.
 */
export const CallStateMsg = m('call.state', { callId: id, media: MediaState.optional(), muted: z.boolean().optional(), held: z.boolean().optional(), trace: z.string().max(64).optional() });
export const CallEnd = m('call.end', { callId: id, reason: z.string().optional() });
export const LineSend = m('line.send', { lineId: id, delegationId: id, text: z.string().min(1) });
// Requests: the host answers with the same reqId (or `error` carrying it).
/** The terminal's screen plus `lines` of history above it (default 200). */
export const LineRead = m('line.read', { reqId: id, lineId: id, lines: z.number().int().positive().optional() });
/** The line's message log, the newest `limit` items (default 50). */
export const LineHistoryRequest = m('line.history', { reqId: id, lineId: id, limit: z.number().int().positive().optional() });
/** The user has read these results in the app: they count as heard. */
export const LineHeard = m('line.heard', { lineId: id, delegationIds: z.array(id) });
/**
 * Design 06 (feature park): bring the voice back on a parked call with a fresh offer. why: speech (the
 * phone heard the user start to talk; it plays what it kept from before into the new session), tap (strip,
 * notification), wake (answer to `call.wake`). → call.resumed | call.ended.
 */
export const CallResume = m('call.resume', { callId: id, media: MediaOffer, why: z.enum(['speech', 'tap', 'wake']) });
/** Send `workspace` again (feature workspace). */
export const WorkspaceSync = m('workspace.sync', {});
/** The terminal (or its session) is in the middle, the app in the foreground and the screen on. */
export const TermLooking = m('term.looking', { addr, looking: z.boolean() });
/** → ack | error. unread: herdr.seen = turn - 1; pinned: herdr.pinned = 1 or removed. */
export const TermMark = m('term.mark', { reqId: id, addr, unread: z.literal(true).optional(), pinned: z.boolean().optional() });
/** → term.attached | error{reqId, code: unknown-terminal | unavailable | too-many-streams}. */
export const TermAttach = m('term.attach', {
	reqId: id,
	addr,
	cols: u16,
	rows: u16,
	observe: z.boolean(),
	/** Scrollback lines in the first paint: default TERM_HISTORY_DEFAULT, at most TERM_HISTORY_MAX. */
	history: z.number().int().min(0).max(TERM_HISTORY_MAX).optional(),
});
export const TermDetach = m('term.detach', { streamId: z.number().int().min(1).max(0xffffffff) });

// Host → client
export const Welcome = m('welcome', {
	protocol: z.number().int(),
	host: z.object({ id: z.string(), name: z.string(), version: z.string() }),
	mediaPlan: MediaPlan,
	limits: z.object({ linkGraceMs: z.number().int().nonnegative() }),
	snapshot: Snapshot,
	/** The features the host turned on for this link (a subset of hello.features). */
	features: featureList.optional(),
});
export const SnapshotMsg = m('snapshot', { snapshot: Snapshot });
export const Lines = m('lines', { lines: z.array(LineInfo) });
/**
 * `workMusic`: whether the device plays its hold music while the agent works on this call, with the
 * voice there and the line open. Absent: the device's own setting decides.
 */
export const CallAccepted = m('call.accepted', { callId: id, media: MediaAnswer, workMusic: z.boolean().optional() });
export const CallRejected = m('call.rejected', { callId: id, code: RejectCode, message: z.string() });
export const CallEnded = m('call.ended', { callId: id, reason: EndReason, message: z.string().optional() });
/**
 * Design 06 (feature park): the voice session is stopped while a delegation runs; the call itself goes on.
 * The client drops its media peer (without reporting it) and waits; it keeps the system call, route and notification.
 */
export const CallParked = m('call.parked', { callId: id });
/** Design 06: something waits to be said on a parked call. Answer with `call.resume{why: wake}`. */
export const CallWake = m('call.wake', { callId: id });
/** Design 06: the answer to `call.resume`. Media then goes as after `call.accepted`. */
export const CallResumed = m('call.resumed', { callId: id, media: MediaAnswer });
export const EventMsg = m('event', { at: z.string(), lineId: id, callId: id.optional(), event: LineEvent });
export const ErrorMsg = m('error', { code: z.string(), message: z.string(), fatal: z.boolean(), reqId: id.optional() });
export const LineScreen = m('line.screen', { reqId: id, lineId: id, text: z.string(), at: z.string() });
export const LineHistory = m('line.history', { reqId: id, lineId: id, items: z.array(HistoryItem) });
/** A request without an answer of its own went well. */
export const Ack = m('ack', { reqId: id });
export const Workspace = m('workspace', { rev: count, machines: z.array(Machine), spaces: z.array(Space), terms: z.array(Term) });
/** Applies only when `rev` is exactly one above the client's; otherwise send workspace.sync. Whole Term per changed terminal. */
export const WorkspacePatch = m('workspace.patch', {
	rev: count,
	terms: z.array(Term).optional(),
	removed: z.array(addr).optional(),
	spaces: z.array(Space).optional(),
	machines: z.array(Machine).optional(),
});
export const TermAttached = m('term.attached', {
	reqId: id,
	streamId: z.number().int().min(1).max(0xffffffff),
	addr,
	observe: z.boolean(),
	/** Send emulator replies as AUTOMATIC_INPUT (kind 6); false: as DATA. */
	automaticInput: z.boolean(),
	/** Observers: RESIZE arrives before the DATA it applies to. */
	resizeNotifications: z.boolean(),
});
export const TermClosed = m('term.closed', {
	streamId: z.number().int().min(1).max(0xffffffff),
	reason: z.string(),
	exitCode: z.number().int().nullable().optional(),
	signal: z.string().nullable().optional(),
});

// ---------- design 05: the session view (The native view), start and stop, focus, approval setting ----------
// Feature `session` (session.*, term.start/stop/decide, host.setting, claude.hook); feature `ui` (ui.focus).

const sessionKey = z.string().min(1).max(400);
const turnCount = z.number().int().min(1).max(50);
const earlier = z.union([count, z.literal('unknown')]);
const promptText = z.string().min(1).max(100_000);
/** The agents `term.start` starts. codex: managed Codex (App Server + TUI, has the native view); codex-plain: Codex in a plain terminal (no the native view). */
export const StartAgent = z.enum(['claude', 'codex', 'codex-plain', 'shell']);
export const UiView = z.enum(['workspace', 'agents', 'terminal', 'session', 'cos', 'call']);

/** → session.snapshot (with reqId) | error{no-session | unknown-terminal | too-many-sessions}. turns: default 20. */
export const SessionOpen = m('session.open', { reqId: id, addr, turns: turnCount.optional() });
export const SessionClose = m('session.close', { sessionKey });
/** → session.page. `before`: the oldest turn id the client holds. */
export const SessionEarlier = m('session.earlier', { reqId: id, sessionKey, before: id, turns: turnCount });
/** → ack (the row shows in patches) | error{busy | not-working | blocked | stale}. now: idle/done; steer: into the running turn; queue: phase 3. */
export const SessionPrompt = m('session.prompt', { reqId: id, sessionKey, promptId: id, text: promptText, when: z.enum(['now', 'steer', 'queue']) });
/** → ack | error. retry/send-anyway on unconfirmed and failed rows; edit/discard/send-now: phase 3. */
export const SessionQueue = m('session.queue', { reqId: id, sessionKey, promptId: id, action: z.enum(['edit', 'discard', 'send-now', 'retry', 'send-anyway']) });
/** → session.answered | error{request-gone | unsupported | tap-required}. */
export const SessionAnswer = m('session.answer', { reqId: id, sessionKey, requestId: z.string().min(1).max(300), answer: WaitingAnswer });
/** → ack. */
export const SessionInterrupt = m('session.interrupt', { reqId: id, sessionKey });
/** → ack once the agent took it (info shows it) | error{unsupported}. */
export const SessionSetting = m('session.setting', { reqId: id, sessionKey, setting: z.enum(['model', 'effort', 'mode']), value: z.string().min(1).max(200), scope: z.enum(['session', 'default']) });
/** Phase 3: → session.completions. */
export const SessionComplete = m('session.complete', { reqId: id, sessionKey, trigger: z.enum(['/', '@']), query: z.string().max(400) });
/** Phase 3: the full text of an item → session.itemData. */
export const SessionItem = m('session.item', { reqId: id, sessionKey, turnId: id, key: id, callId: id.optional() });
export const SessionReadMarkdown = m('session.readMarkdown', { reqId: id, sessionKey, reference: z.string().min(1).max(4096) });
/** An image of the session's transcript, by its record and its place among that record's images (ADR-0018) → session.image. */
export const SessionReadImage = m('session.readImage', { reqId: id, sessionKey, record: z.string().min(1).max(200), index: z.number().int().nonnegative().max(10_000) });
/** From a notification's Approve/Deny → session.answered | error{request-gone}. */
export const TermDecide = m('term.decide', { reqId: id, addr, requestId: z.string().min(1).max(300), decision: z.enum(['approve', 'deny']) });
/** What waits on an answer (the CLI's `gjetr pending`): one terminal, or every one → term.waiting. */
export const TermPending = m('term.pending', { reqId: id, addr: addr.optional() });
/**
 * The CLI's `gjetr answer` (voice and CoS, 05 §7): approve or deny the request shown now, through the
 * host's engine with its claim, request-id check and "Require a tap" gate. approve is the lasting option
 * when Codex offers one, unless `once`. → session.answered | error{request-gone | tap-required | unsupported | unavailable}.
 */
export const TermAnswer = m('term.answer', { reqId: id, addr, requestId: z.string().min(1).max(300), answer: z.enum(['approve', 'deny']), once: z.boolean().optional() });
/**
 * The live provider per kind of line: the Chief of Staff, Codex sessions the host started, and Claude
 * Code sessions. A provider is named as the host names it (`fused`, `stock`, `mediated`, ...); the host
 * says which it offers for each kind, so new ones need no new client. A choice counts from the next call.
 */
export const LiveKind = z.enum(['cos', 'codex', 'claude']);
export const LiveProviderName = z.string().regex(/^[a-z0-9-]{1,40}$/);
const LiveChoices = z.object({ cos: LiveProviderName, codex: LiveProviderName, claude: LiveProviderName });
const LiveOptions = z.object({ cos: z.array(LiveProviderName).max(32), codex: z.array(LiveProviderName).max(32), claude: z.array(LiveProviderName).max(32) });
/** Design 06: seconds of quiet before a call with an open delegation is parked; 0 = never. */
export const ParkAfterSec = z.number().int().min(0).max(600);
/**
 * "Require a tap to approve", "Park the call after" → host.settings to every link, and ack. Each field
 * is optional (older phones always send requireTap); the host answers error{bad-setting} to one with neither.
 */
export const HostSetting = m('host.setting', { reqId: id, requireTap: z.boolean().optional(), parkAfterSec: ParkAfterSec.optional(), live: z.object({ kind: LiveKind, provider: LiveProviderName }).optional() });
/** → term.started | error. machine: omitted = the host's own. prompt: Claude's first message (managed Codex takes its first message through session.prompt). */
export const TermStart = m('term.start', {
	reqId: id,
	machine: z.string().min(1).max(100).optional(),
	/**
	 * An absolute path, `~/…`, or with a `startId` a folder's bare name: one the host knows on that machine (its terminals' folders,
	 * Herdr's spaces). None or several: error{no-folder | ambiguous-folder} with `folders` to choose from.
	 */
	cwd: z.string().min(1).max(4096),
	agent: StartAgent,
	spaceId: z.string().min(1).max(200).optional(),
	name: z.string().min(1).max(32).optional(),
	/** Sent for every agent; a managed Codex gets it from the host once its server listens. A shell has no use for it. */
	prompt: promptText.optional(),
	/**
	 * The start's own id: asked for again, the first terminal is answered and none is started. It is also the
	 * promptId of `prompt` (`agent.receipt`). For something else than the first time: error{prompt-id-used}.
	 * error{start-unknown}: it may have started, at this try or an earlier one, and nothing more was done. Asked
	 * for again it is found or stays unknown; it is never started twice. Any other error: nothing was started.
	 */
	startId: id.optional(),
	/** What asked for it, kept as a label on the terminal (Term.origin). */
	origin: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
	/** In the agent's own words. Not for a shell. */
	model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/[\]@-]{0,99}$/).optional(),
	effort: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
});
/** → ack. kill = kill, then remove. */
export const TermStop = m('term.stop', { reqId: id, addr, how: z.enum(['interrupt', 'kill']) });
/**
 * An agent's session by its terminal, for a client that follows none: its newest turns, or those before the turn
 * `before` → AgentPage (v3/agent.ts) | error{unknown-terminal | exited | no-session | not-ready | stale}. Waits a
 * while for a session nobody has open. Marks nothing as seen.
 */
export const AgentRead = m('agent.read', { reqId: id, addr, turns: turnCount, before: id.optional() });
/**
 * The text an agent's terminal shows, also one with no session view → AgentScreen | error{unknown-terminal |
 * not-agent | unavailable}. `lines` of history above the screen too: hc scrolls a full-screen program for them,
 * so leave them out unless they are needed.
 */
export const AgentScreenRequest = m('agent.screen', { reqId: id, addr, lines: count.max(2000).optional() });
/**
 * To an agent's session by its terminal, from a client that follows no session → AgentReceipt (v3/agent.ts) |
 * error{prompt-id-used}: the id was another prompt's, or another session's. now: at rest; steer: into the
 * running turn; queue: at once if at rest, else held by the host until it is. The same words to the same
 * session are not typed again while the host still holds the first, nor within a minute of it, nor within ten
 * unless it landed and the turn it landed in has ended. `allowRepeat` sends them all the same.
 */
export const AgentSend = m('agent.send', { reqId: id, addr, promptId: id, text: promptText, when: z.enum(['now', 'steer', 'queue']), allowRepeat: z.boolean().optional() });
/**
 * What became of a prompt sent through this host, by any client → AgentReceipt | error{unknown-prompt |
 * start-unknown}: start-unknown, it went with a `term.start` that may have happened.
 */
export const AgentReceiptRequest = m('agent.receipt', { reqId: id, promptId: id });
/** What is in the middle of the screen (sent after 300 ms of quiet). Session view: the top visible turn, the card shown, following. */
export const UiFocus = m('ui.focus', {
	rev: count,
	view: UiView,
	addr: addr.optional(),
	lineId: id.optional(),
	turnId: id.optional(),
	requestId: z.string().min(1).max(300).optional(),
	following: z.boolean().optional(),
});
/** The Claude session hook (ADR-0006 label) on a machine: check, or install with the user's consent → claude.hook.state. */
export const ClaudeHook = m('claude.hook', { reqId: id, machine: z.string().min(1).max(100).optional(), action: z.enum(['check', 'install']) });

export const SessionSnapshot = m('session.snapshot', {
	reqId: id.optional(),
	sessionKey,
	/** Rotation (/clear, --resume, a new thread): the key this one replaces. */
	replaces: sessionKey.optional(),
	addr,
	agent: z.enum(['claude-code', 'codex']),
	rev: count,
	info: SessionInfo,
	turns: z.array(Turn),
	earlier,
	pending: PendingRequest.nullable(),
	rows: z.array(PromptRow),
	problem: z.string().max(400).optional(),
});
/** Applies only when rev is exactly one above the client's; otherwise session.open again. */
export const SessionPatch = m('session.patch', {
	sessionKey,
	rev: count,
	turns: z.array(TurnPatch).optional(),
	removed: z.array(id).optional(),
	info: SessionInfo.optional(),
	pending: PendingRequest.nullable().optional(),
	rows: z.array(PromptRow).optional(),
	earlier: earlier.optional(),
	problem: z.string().max(400).nullable().optional(),
});
export const SessionPage = m('session.page', { reqId: id, sessionKey, turns: z.array(Turn), earlier });
export const SessionAnswered = m('session.answered', {
	reqId: id,
	ok: z.boolean(),
	/** What was sent, in words: "Allow (accept)". */
	sent: z.string().max(400).optional(),
	outcome: z.enum(['sent', 'refused', 'gone', 'uncertain']).optional(),
	error: z.string().max(400).optional(),
});
export const SessionClosed = m('session.closed', { sessionKey, reason: z.enum(['no-session', 'exited', 'switched', 'host']) });
export const SessionCompletions = m('session.completions', {
	reqId: id,
	items: z.array(z.object({ insert: z.string(), label: z.string(), detail: z.string().optional(), scope: z.string().optional() })).max(200),
});
export const SessionItemData = m('session.itemData', { reqId: id, text: z.string(), cut: Cut.optional() });
export const SessionMarkdown = m('session.markdown', { reqId: id, name: z.string().min(1).max(4096), text: z.string() });
/** The image's bytes, base64. Protocol 3 carries a body this long in parts; a v1 link has no room for most. */
export const SessionImage = m('session.image', { reqId: id, mediaType: z.string().min(1).max(100), data: z.string().min(1) });
/** At welcome (feature session) and on every change. */
/** `live`: the provider chosen per kind of line; `liveOptions`: the ones the host offers for each (absent from a host that offers no choice). */
export const HostSettings = m('host.settings', { requireTap: z.boolean(), parkAfterSec: ParkAfterSec.optional(), live: LiveChoices.optional(), liveOptions: LiveOptions.optional() });
// ---------- ADR-0016: the host's own theme (feature `theme`) ----------

/** A colour as the theme tables write it: `#rrggbb`, or `#rrggbbaa` for one with alpha. */
export const ThemeColor = z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/);
const shadowNum = String.raw`-?\d{1,3}(?:\.\d{1,3})?(?:px)?`;
const shadowColor = String.raw`(?:rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*[\d.]{1,5}\s*\)|#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?)`;
const shadowOne = String.raw`(?:inset\s+)?${shadowNum}(?:\s+${shadowNum}){1,3}\s+${shadowColor}`;
/** An elevation as a CSS box-shadow: `none`, or up to four plain shadows. Nothing else gets into a page's sheet. */
export const ThemeShadow = z.string().max(300).regex(new RegExp(String.raw`^(?:none|${shadowOne}(?:\s*,\s*${shadowOne}){0,3})$`));
/** One mode of a theme, derived (packages/theme `Derived`, without its `moved` list): what the pages, Compose and the terminal draw with. */
export const ThemeTable = z.object({
	theme: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
	mode: z.enum(['light', 'dark']),
	oled: z.boolean(),
	/** Role (`canvas`, `text-muted` …) → colour. */
	colors: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,39}$/), ThemeColor).refine((c) => Object.keys(c).length <= 80, 'at most 80 colours'),
	/** The terminal's sixteen, in ANSI order. */
	ansi: z.array(ThemeColor).length(16),
	/** The three elevations. */
	elev: z.tuple([ThemeShadow, ThemeShadow, ThemeShadow]),
});
/**
 * The host's theme (Omarchy's current one), derived on the host: its name and each mode it has, and OLED black
 * over a dark one. Right after `welcome` and when the host's theme changes; never from a host without one.
 */
export const HostTheme = m('host.theme', {
	name: z.string().min(1).max(100),
	modes: z
		.array(ThemeTable)
		.min(1)
		.max(3)
		.refine((ms) => new Set(ms.map((t) => `${t.mode}/${t.oled}`)).size === ms.length && ms.every((t) => t.mode === 'dark' || !t.oled), 'each mode once, OLED only over dark'),
});
/** Answer to term.pending: each terminal that waits, with the card it shows (the same as session.*'s pending). */
export const TermWaiting = m('term.waiting', {
	reqId: id,
	waiting: z.array(z.object({ addr, name: z.string().max(200).optional(), request: PendingRequest })).max(200),
});
export const TermStarted = m('term.started', {
	reqId: id,
	addr,
	lineId: id.optional(),
	/** This startId had started it already; nothing was started now. */
	again: z.literal(true).optional(),
	/**
	 * With a startId, its terminal when this was answered. ended: its agent is gone, also one that ended at once.
	 * unknown: it was started, and hc does not say how it is now (its machine does not answer).
	 */
	state: z.enum(['running', 'ended', 'unknown']).optional(),
	/** Claude: whether its folder is trusted, looked up before the start. Untrusted, it asks before it reads the prompt. */
	trust: z.enum(['trusted', 'untrusted', 'unknown']).optional(),
	/** What became of `prompt`; absent for an agent with no session view to follow it in (codex-plain). */
	message: AgentReceipt.optional(),
});
// ---------- design 10: usage of every Claude and Codex account (feature `usage`) ----------

/** ISO-8601, as `statusAt` and `changedAt` already are. */
const iso = z.string().min(1).max(40);

export const UsageWindow = z.object({
	/** Stable within the account: '5h', '7d', 'model:<slug>', 'limit:<id>'. Clients key on it and show `label`. */
	id: z.string().min(1).max(100),
	/** For scoped windows (a model, a metered feature). Absent for 5h and 7d. */
	label: z.string().max(60).optional(),
	/** 0–100 as the provider said; null when it listed the window without a figure. */
	usedPercent: z.number().min(0).max(100).nullable(),
	windowMins: z.number().int().positive().optional(),
	resetsAt: iso.optional(),
	/** When this figure was read at its source. Every window has its own. */
	asOf: iso,
});

export const UsageAccount = z.object({
	/** Opaque. The same for one (provider, account, organisation) on every host and after every restart. */
	id,
	provider: z.enum(['claude', 'codex']),
	/** The user's alias for it, else its email. */
	label: z.string().max(200),
	plan: z.string().max(60).optional(),
	/** ok: usable. blocked: at a limit. relogin: the login is dead. unknown: found, never read. A client reads a value it does not know as unknown. */
	state: z.enum(['ok', 'blocked', 'relogin', 'unknown']),
	/** With `blocked`: when it can serve again. Absent when no end is known (credits used up). */
	usableAt: iso.optional(),
	/** A client drops a value it does not know. */
	blockedBy: z.enum(['limit', 'credits', 'workspace']).optional(),
	windows: z.array(UsageWindow).max(16),
	credits: z
		.object({ unlimited: z.boolean().optional(), balance: z.string().max(40).optional(), usedPercent: z.number().min(0).max(100).optional(), resetsAt: iso.optional() })
		.optional(),
	/** Agent processes on the host that run on this account now. */
	running: count,
	/** The login a plain `claude` or `codex` uses on the host. */
	isDefault: z.boolean().optional(),
	/** The last read failed; `windows` are the last good ones. A client reads a `kind` it does not know as unavailable. */
	failing: z.object({ kind: z.enum(['rate-limited', 'login', 'unavailable', 'unsupported']), retryAt: iso.optional() }).optional(),
});

/**
 * Feature `usage`. Sent right after `welcome` and on change. The whole state: the client replaces what it had.
 * A change is sent within a second; a change in `asOf` alone waits for a real change or 60 s. Only absolute
 * times: ages are judged where the picture is drawn.
 */
export const Usage = m('usage', {
	/** The host's clock when it sent this. */
	at: iso,
	accounts: z.array(UsageAccount).max(64),
	/** Things only the usage page shows: "cswap speaks schema 2", "no Codex login found". */
	problems: z.array(z.object({ source: z.string().max(40), message: z.string().max(400) })).max(8).optional(),
});

export const ClaudeHookState = m('claude.hook.state', {
	reqId: id,
	machine: z.string(),
	/** installed: ours (or Gjetr Obsidian's) is there and current; outdated: an older one; missing: none; refused: the settings file cannot be changed safely (why). */
	state: z.enum(['installed', 'outdated', 'missing', 'refused', 'unavailable']),
	settingsPath: z.string().optional(),
	scriptPath: z.string().optional(),
	why: z.string().max(400).optional(),
});

/** Error codes of the session feature (`error{reqId, code}`). */
export const SESSION_ERRORS = [
	'unknown-terminal', 'no-session', 'busy', 'not-working', 'blocked', 'tap-required', 'request-gone', 'unsupported', 'stale', 'too-many-sessions', 'unavailable',
	'prompt-id-used', 'unknown-prompt', 'exited', 'not-ready', 'not-agent', 'no-folder', 'ambiguous-folder', 'start-unknown',
] as const;

export const ClientMessage = z.discriminatedUnion('t', [
	Hello, Sync, CallStart, CallStateMsg, CallEnd, CallResume, LineSend, LineRead, LineHistoryRequest, LineHeard,
	WorkspaceSync, TermLooking, TermMark, TermAttach, TermDetach,
	SessionOpen, SessionClose, SessionEarlier, SessionPrompt, SessionQueue, SessionAnswer, SessionInterrupt, SessionSetting,
	SessionComplete, SessionItem, SessionReadMarkdown, SessionReadImage, TermDecide, TermPending, TermAnswer, HostSetting, TermStart, TermStop, UiFocus, ClaudeHook,
	AgentRead, AgentScreenRequest, AgentSend, AgentReceiptRequest,
]);
export const HostMessage = z.discriminatedUnion('t', [
	Welcome, SnapshotMsg, Lines, CallAccepted, CallRejected, CallEnded, CallParked, CallWake, CallResumed, EventMsg, ErrorMsg, LineScreen, LineHistory,
	Ack, Workspace, WorkspacePatch, TermAttached, TermClosed,
	SessionSnapshot, SessionPatch, SessionPage, SessionAnswered, SessionClosed, SessionCompletions, SessionItemData, SessionMarkdown, SessionImage,
	HostSettings, TermWaiting, TermStarted, ClaudeHookState, Usage, HostTheme,
]);

export type MediaPlan = z.infer<typeof MediaPlan>;
export type MediaOffer = z.infer<typeof MediaOffer>;
export type MediaAnswer = z.infer<typeof MediaAnswer>;
export type MediaState = z.infer<typeof MediaState>;
export type Device = z.infer<typeof Device>;
export type DeviceKind = z.infer<typeof DeviceKind>;
export type LineInfo = z.infer<typeof LineInfo>;
export type CallInfo = z.infer<typeof CallInfo>;
export type Snapshot = z.infer<typeof Snapshot>;
export type LineEvent = z.infer<typeof LineEvent>;
export type LineActivity = NonNullable<LineInfo['activity']>;
export type HistoryItem = z.infer<typeof HistoryItem>;
export type DelegationState = z.infer<typeof DelegationState>;
export type DelegationOutcome = z.infer<typeof DelegationOutcome>;
export type RejectCode = z.infer<typeof RejectCode>;
export type EndReason = z.infer<typeof EndReason>;
export type Machine = z.infer<typeof Machine>;
export type Tab = z.infer<typeof Tab>;
export type Space = z.infer<typeof Space>;
export type Attention = z.infer<typeof Attention>;
export type Term = z.infer<typeof Term>;
export type StartAgent = z.infer<typeof StartAgent>;
export type UiView = z.infer<typeof UiView>;
export type SessionSnapshot = z.infer<typeof SessionSnapshot>;
export type SessionPatch = z.infer<typeof SessionPatch>;
export type SessionError = (typeof SESSION_ERRORS)[number];
export type UsageWindow = z.infer<typeof UsageWindow>;
export type UsageAccount = z.infer<typeof UsageAccount>;
/** The `usage` message without `v` and `t`. */
export type UsageBody = Omit<z.infer<typeof Usage>, 'v' | 't'>;
export type ClientMessage = z.infer<typeof ClientMessage>;
export type HostMessage = z.infer<typeof HostMessage>;

/** Message bodies without the `v` field, for constructing messages. */
type Body<M> = M extends { v: number } ? Omit<M, 'v'> : never;
export type ClientBody = Body<ClientMessage>;
export type HostBody = Body<HostMessage>;

export class ProtocolError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
		this.name = 'ProtocolError';
	}
}

const KNOWN_CLIENT = new Set(ClientMessage.options.map((o) => o.shape.t.value as string));
const KNOWN_HOST = new Set(HostMessage.options.map((o) => o.shape.t.value as string));

function parseWith<T>(schema: z.ZodType<T>, known: Set<string>, json: unknown): T | null {
	if (typeof json !== 'object' || json === null) throw new ProtocolError('bad-message', 'message is not an object');
	const t = (json as { t?: unknown }).t;
	const v = (json as { v?: unknown }).v;
	if (typeof t !== 'string') throw new ProtocolError('bad-message', 'message has no t');
	if (v !== PROTOCOL) throw new ProtocolError('bad-version', `unsupported message version ${String(v)}`);
	if (!known.has(t)) return null; // unknown types are ignored
	const r = schema.safeParse(json);
	if (!r.success) throw new ProtocolError('bad-message', `${t}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`);
	return r.data;
}

/** Validates a decoded client message. Returns null for unknown message types (ignore them). */
export function parseClientMessage(json: unknown): ClientMessage | null {
	return parseWith(ClientMessage, KNOWN_CLIENT, json);
}

/** Validates a decoded host message. Returns null for unknown message types (ignore them). */
export function parseHostMessage(json: unknown): HostMessage | null {
	return parseWith(HostMessage, KNOWN_HOST, json);
}

export function clientMessage(body: ClientBody): ClientMessage {
	return { v: PROTOCOL, ...body } as ClientMessage;
}

export function hostMessage(body: HostBody): HostMessage {
	return { v: PROTOCOL, ...body } as HostMessage;
}

/** Picks the highest protocol version both sides speak, or null. */
export function negotiate(offered: readonly number[]): number | null {
	return offered.includes(PROTOCOL) ? PROTOCOL : null;
}
