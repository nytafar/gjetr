// Ports of the engine (design 02, 4.3–4.5). Adapters live in other packages; fakes in ./testing.
import type { ClientMessage, Clock, DelegationOutcome, Device, HostBody, LineInfo, MediaAnswer, MediaOffer, MediaPlan, RejectCode } from '@gjetr/protocol';

// ---------- VoiceProvider ----------

export interface SeedItem {
	role: 'user' | 'assistant' | 'developer';
	text: string;
}

export interface VoiceCapabilities {
	mediaPlan: MediaPlan;
	seed: { maxItems: number; maxTokens: number } | null;
	/** Longest text one say() may carry. */
	maxSayChars: number;
	/** How results are read aloud on this provider's calls. Absent: the engine's own rules (QUEUED_READOUT). */
	readout?: Readout;
}

/**
 * How the engine reads results aloud on a provider's calls. A provider states it so that set-ups
 * can be tried against each other on the same engine (the stock Codex Live provider beside the
 * fused one).
 */
export interface Readout {
	/** false: the call is never parked; the voice session lives as long as the call. */
	park: boolean;
	/**
	 * `queue`: wait for a quiet line and for the estimated end of what was said before.
	 * `at-once`: say a result when it comes (after `settleMs`), as Codex's own client does.
	 */
	pace: 'queue' | 'at-once';
	/** After the media connects, nothing is said for this long. */
	settleMs: number;
	/**
	 * `speakable`: code and tables out, cut to the policy's cap, split into chunks.
	 * `whole`: the answer as written, in one say; one longer than `maxSayChars` is not spoken and stays unheard.
	 */
	shape: 'speakable' | 'whole';
	/** false: a result is spoken even when nearly the same was said lately. */
	dedupe: boolean;
	/** false: results that were unheard before the voice came up are not spoken on it. */
	backlog: boolean;
	/**
	 * When a result counts as said. `ack`: when say() resolves (the provider took the text).
	 * `caption`: when the voice starts to talk after it; until then it stays unheard.
	 */
	confirm: 'ack' | 'caption';
	/**
	 * Hold music on the device while the agent works, with the voice there and the line open:
	 * true plays it, false keeps the line silent; absent leaves it to the device's own setting.
	 * It still stops when anyone speaks, and never plays on the speaker.
	 */
	workMusic?: boolean;
}

/** The engine's own rules, for a provider that states none. */
export const QUEUED_READOUT: Readout = { park: true, pace: 'queue', settleMs: 0, shape: 'speakable', dedupe: true, backlog: true, confirm: 'ack' };

export interface VoiceOpenRequest {
	callId: string;
	/** The line the call is on. */
	lineId: string;
	/** System instructions for the voice model. */
	instructions: string;
	seed: SeedItem[];
	media: MediaOffer;
}

export type VoiceEvent =
	| { type: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean; itemId: string }
	| { type: 'handoff'; id: string; text: string }
	| { type: 'closed'; reason: 'requested' | 'provider' | 'error'; code?: OpenErrorCode; message?: string };

export interface VoiceSession {
	readonly media: MediaAnswer;
	readonly providerSessionId: string;
	onEvent(h: (e: VoiceEvent) => void): void;
	/** Speaks one chunk. Only the engine's speech queue calls this. */
	say(text: string): Promise<void>;
	/** Idempotent. */
	close(): Promise<void>;
}

export interface VoiceProvider {
	readonly id: string;
	capabilities(): VoiceCapabilities;
	/** Throws VoiceOpenError. */
	open(req: VoiceOpenRequest, signal: AbortSignal): Promise<VoiceSession>;
}

export type OpenErrorCode = Extract<RejectCode, 'not-logged-in' | 'too-old' | 'quota' | 'bad-media' | 'no-answer' | 'busy' | 'provider-unavailable'>;

export class VoiceOpenError extends Error {
	readonly code: OpenErrorCode;
	constructor(code: OpenErrorCode, message: string) {
		super(message);
		this.code = code;
		this.name = 'VoiceOpenError';
	}
}

// ---------- Targets ----------

export interface DelegationRequest {
	id: string;
	text: string;
	/** Handed off by the voice on a call, or typed (`line.send`). */
	via?: 'call' | 'text';
}

export type DelegationEvent =
	| { type: 'accepted' }
	| { type: 'progress'; text: string }
	/** `outcome`: what the target says it did (CoS: its opening status word); final results only. */
	| { type: 'result'; text: string; status: 'ok' | 'question'; final: boolean; outcome?: DelegationOutcome }
	| { type: 'failed'; message: string }
	/**
	 * The request was folded into a later one (a Codex session steers it into the turn that runs):
	 * its answer comes as the result of `into`. Ends the stream like a result does.
	 */
	| { type: 'merged'; into: string };

/**
 * Who receives delegations on a line.
 * Invariants: the same req.id never starts work twice; the stream ends with exactly one
 * result{final:true} or failed; work continues even if nobody iterates.
 */
export interface Targets {
	list(): Promise<LineInfo[]>;
	/**
	 * The terminal's screen plus `lines` of history above it, as plain text (no escape sequences).
	 * Only targets whose lines are terminals have it; it throws NotATerminal for other lines.
	 */
	read?(lineId: string, lines: number): Promise<string>;
	/**
	 * Calls `onChange` when the lines may have changed (activity, where, state, the set of lines).
	 * Bursts are fine: the engine debounces and lists again. Returns a stop function.
	 */
	watch?(onChange: () => void): () => void;
	delegate(lineId: string, req: DelegationRequest): AsyncIterable<DelegationEvent>;
	cancel(lineId: string, delegationId: string): Promise<void>;
}

export class NotATerminal extends Error {
	constructor(lineId: string) {
		super(`${lineId} is not a terminal`);
		this.name = 'NotATerminal';
	}
}

// ---------- LiveProvider (design 09, ADR-0001) ----------

/**
 * A live provider owns a line's call and its work: the voice that talks on the line, and the work a
 * handoff on it (or a typed request) becomes. Two adapters: the mediated provider (a separate
 * voice whose handoffs go to the line's target, through the engine) and the fused provider (the
 * voice on a Codex session's own thread, where Codex turns the handoff into work itself).
 *
 * The engine keeps everything else for both: the speech queue, parking, unheard results, the
 * line log and the phone protocol. Lines are still listed by `Targets`. `VoiceProvider` and
 * `Targets` remain the mediated provider's two parts.
 */
export interface LiveProvider extends VoiceProvider {
	/** As `Targets.delegate`, for this provider's lines. */
	delegate(lineId: string, req: DelegationRequest): AsyncIterable<DelegationEvent>;
	cancel(lineId: string, delegationId: string): Promise<void>;
}

/** The mediated provider: `voice` talks, `targets` work. */
export function mediatedProvider(voice: VoiceProvider, targets: Targets): LiveProvider {
	return {
		id: voice.id,
		capabilities: () => voice.capabilities(),
		open: (req, signal) => voice.open(req, signal),
		delegate: (lineId, req) => targets.delegate(lineId, req),
		cancel: (lineId, delegationId) => targets.cancel(lineId, delegationId),
	};
}

// ---------- Features (design 04, 4.1) ----------

/** Client messages that belong to an opt-in feature: the link routes them to the feature session, not the engine. */
export type FeatureMessage = Extract<ClientMessage, { t: (typeof FEATURE_MESSAGE_TYPES)[number] }>;
export const FEATURE_MESSAGE_TYPES = [
	'workspace.sync', 'term.looking', 'term.mark', 'term.attach', 'term.detach',
	'session.open', 'session.close', 'session.earlier', 'session.prompt', 'session.queue', 'session.answer', 'session.interrupt', 'session.setting',
	'session.complete', 'session.item', 'session.readMarkdown', 'session.readImage', 'term.decide', 'term.pending', 'term.answer', 'host.setting', 'term.start', 'term.stop', 'ui.focus', 'claude.hook',
	'agent.read', 'agent.screen', 'agent.send', 'agent.receipt',
] as const;
export const FEATURE_MESSAGES: ReadonlySet<string> = new Set(FEATURE_MESSAGE_TYPES);

/** One device link with features turned on, as the feature session sees it. */
export interface FeatureLink {
	readonly device: Device;
	/** The features turned on for this link (asked for and offered). */
	readonly features: ReadonlySet<string>;
	send(body: HostBody): void;
	sendBinary(data: Uint8Array): void;
	/** A protocol 3 link (design 11): what has no v1 form. Absent on a v1 link. */
	readonly v3?: FeatureLink3;
}

/** What a feature sends a protocol 3 link beyond v1's messages (design 11, sections 4 and 5). */
export interface FeatureLink3 {
	/** A subscription's snapshot or patch; `body` is the subscription's content (a session's, here). */
	sub(sub: number, t: 'sub.snap' | 'sub.patch', epoch: string, rev: number, body: unknown): void;
	/** The subscription ended on the host's side. */
	end(sub: number, code: 'no-session' | 'exited' | 'switched' | 'unknown-terminal' | 'too-many' | 'unsupported' | 'host', message?: string): void;
	/** The answer to a page's request, where it has no v1 message (a session page). */
	rep(rid: string, body: unknown, code?: string): void;
}

/** Lives as long as the link. Messages and binary frames arrive in link order. */
export interface FeatureSession {
	message(msg: FeatureMessage): void;
	binary(data: Uint8Array): void;
	/** A protocol 3 link follows a session (design 11, 4.2): `epoch` and `rev` are what it holds, if anything. */
	sub?(sub: number, addr: string, epoch?: string, rev?: number): void;
	unsub?(sub: number): void;
	close(): void;
}

/**
 * What the host offers beyond lines and calls (the herdr client: workspace, term, session; usage; theme). The
 * device's link opens a session of them beside the engine and routes feature messages and binary frames to it
 * (apps/host v3/link3.ts); the engine itself offers only `park`.
 */
export interface Features {
	offered(): readonly string[];
	open(link: FeatureLink): FeatureSession;
}

// ---------- LineStore ----------

/**
 * `joined`: a handoff that repeated a running or just finished request; no work was started for it.
 * Also a request a provider folded into a later one (`merged`): its answer is that one's.
 * Timing trace, by id only and never with text: `handoff` when the voice provider hands one off
 * (every arrival, repeats included), `speak` when a chunk is sent to be spoken (say()), `park` when
 * the voice session was stopped on a call that goes on, `resume` when it was asked back (status: why).
 */
export type LogKind = 'call-start' | 'call-end' | 'utterance' | 'delegation' | 'joined' | 'progress' | 'result' | 'said' | 'handoff' | 'speak' | 'park' | 'resume';

export interface LogEntry {
	at: string;
	lineId: string;
	kind: LogKind;
	callId?: string;
	providerSessionId?: string;
	deviceId?: string;
	/** `call-start`: the live provider that carries the call. */
	provider?: string;
	role?: 'user' | 'assistant';
	text?: string;
	delegationId?: string;
	/** `joined`: the delegation it joined. */
	joins?: string;
	status?: string;
	/** `call-end`: the reason the device gave in `call.end` (who hung up, or `bad-media`). */
	endedBy?: string;
	/** `result`: what the target says it did. */
	outcome?: DelegationOutcome;
}

/** Append-only. `append` resolves once the entry is durable. */
export interface LineStore {
	append(entry: LogEntry): Promise<void>;
	read(lineId: string, opts?: { last?: number }): Promise<LogEntry[]>;
}

// ---------- Config ----------

export interface EngineConfig {
	host: { id: string; name: string; version: string };
	/** Voice instructions per line kind. */
	prompts: { cos: string; session: string; test?: string };
	policy: EnginePolicy;
}

export interface EnginePolicy {
	/** Hang up after this much silence with no pending delegation. */
	idleCloseMs: number;
	/** Cap for keeping a call open while a delegation is pending. */
	pendingHoldMs: number;
	/** The call survives a lost control link this long. */
	linkGraceMs: number;
	/** Transcript silence before the host speaks. */
	quietMs: number;
	/** Speak anyway after a chunk has waited this long. */
	maxHoldMs: number;
	/** Estimate of speaking rate, to guess when the previous chunk is done. */
	charsPerSec: number;
	/** Cap on a spoken answer, cut at a sentence end. */
	maxAnswerChars: number;
	/**
	 * A handoff with the same text as a request on the same call joins it while that request runs
	 * and this long after it finished: the voice provider re-emits a handoff for one utterance.
	 */
	handoffJoinMs: number;
	/** A result nearly the same as something the voice said this recently is not spoken again. */
	repeatWindowMs: number;
	/**
	 * Design 06: park a call (stop the voice session, keep the call) when a delegation on its line is
	 * open, nothing waits to be said, and nothing was heard or said this long. 0 = never. The host's
	 * setting (`EngineDeps.parkAfterMs`) wins over this.
	 */
	parkAfterMs: number;
	/** Longest a parked call waits on an open delegation before it is hung up (`idle`). */
	parkedMaxMs: number;
}

export const DEFAULT_POLICY: EnginePolicy = {
	idleCloseMs: 120_000,
	pendingHoldMs: 600_000,
	linkGraceMs: 30_000,
	quietMs: 2_000,
	maxHoldMs: 8_000,
	charsPerSec: 15,
	maxAnswerChars: 2_000,
	handoffJoinMs: 30_000,
	repeatWindowMs: 60_000,
	parkAfterMs: 15_000,
	// targets-hc follows a session turn for at most 6 × 300 s and then always gives a final result;
	// twice that leaves room for a CoS turn (no cap of its own) and still ends a forgotten call.
	parkedMaxMs: 3_600_000,
};

export type { Clock };
