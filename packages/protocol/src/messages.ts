// Wire protocol v1 between host and clients (design 02, chapter 5).
// JSON text messages. Every message has `v: 1` and `t`. Unknown `t` and unknown fields are
// ignored by receivers, so additions do not bump the version.
import { z } from 'zod';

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
	/** Finer than state: waiting = needs Lasse (dialog, question, blocked send); done = turn ended, not seen since. */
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
export const LineEvent = z.discriminatedUnion('type', [
	z.object({ type: z.literal('transcript'), role: z.enum(['user', 'assistant']), text: z.string(), final: z.boolean() }),
	z.object({ type: z.literal('delegation'), delegationId: id, state: DelegationState, text: z.string().optional() }),
	z.object({ type: z.literal('attention'), kind: z.literal('result-waiting'), text: z.string(), delegationId: id.optional() }),
]);

/** One entry of a line's message log (`line.history`). said = Lasse (transcript), heard = the voice, result = answer from CoS/session. */
export const HistoryItem = z.object({
	at: z.string(),
	kind: z.enum(['said', 'heard', 'result', 'delegation']),
	text: z.string(),
	delegationId: id.optional(),
	/** Only on results: not heard yet. */
	unheard: z.boolean().optional(),
});

// ---------- design 04: the herdr client (workspace, terminals) ----------

/**
 * Opt-in features (design 04, 4.1). A client asks for them in `hello.features`; the host answers
 * with those it turned on in `welcome.features`. Known: workspace, term (phase 1), session, ui (later).
 * Unknown names are allowed on the wire and simply not turned on.
 */
export const FEATURES = ['workspace', 'term', 'session', 'ui'] as const;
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
	/** Has a session label and a known format: the session view is offered (phase 2). */
	session: z.literal('claude-code').optional(),
	size: z.object({ cols: count, rows: count }).optional(),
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
export const CallStateMsg = m('call.state', { callId: id, media: MediaState.optional(), muted: z.boolean().optional(), held: z.boolean().optional() });
export const CallEnd = m('call.end', { callId: id, reason: z.string().optional() });
export const LineSend = m('line.send', { lineId: id, delegationId: id, text: z.string().min(1) });
// Requests: the host answers with the same reqId (or `error` carrying it).
/** The terminal's screen plus `lines` of history above it (default 200). */
export const LineRead = m('line.read', { reqId: id, lineId: id, lines: z.number().int().positive().optional() });
/** The line's message log, the newest `limit` items (default 50). */
export const LineHistoryRequest = m('line.history', { reqId: id, lineId: id, limit: z.number().int().positive().optional() });
/** Lasse has read these results in the app: they count as heard. */
export const LineHeard = m('line.heard', { lineId: id, delegationIds: z.array(id) });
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
export const CallAccepted = m('call.accepted', { callId: id, media: MediaAnswer });
export const CallRejected = m('call.rejected', { callId: id, code: RejectCode, message: z.string() });
export const CallEnded = m('call.ended', { callId: id, reason: EndReason, message: z.string().optional() });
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

export const ClientMessage = z.discriminatedUnion('t', [
	Hello, Sync, CallStart, CallStateMsg, CallEnd, LineSend, LineRead, LineHistoryRequest, LineHeard,
	WorkspaceSync, TermLooking, TermMark, TermAttach, TermDetach,
]);
export const HostMessage = z.discriminatedUnion('t', [
	Welcome, SnapshotMsg, Lines, CallAccepted, CallRejected, CallEnded, EventMsg, ErrorMsg, LineScreen, LineHistory,
	Ack, Workspace, WorkspacePatch, TermAttached, TermClosed,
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
export type RejectCode = z.infer<typeof RejectCode>;
export type EndReason = z.infer<typeof EndReason>;
export type Machine = z.infer<typeof Machine>;
export type Tab = z.infer<typeof Tab>;
export type Space = z.infer<typeof Space>;
export type Attention = z.infer<typeof Attention>;
export type Term = z.infer<typeof Term>;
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
