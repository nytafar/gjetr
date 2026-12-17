// SessionService (design 05, 5.5): the module behind session.*, one per host. It finds the source
// of each agent terminal (a Claude transcript through its session label, a managed Codex thread
// through its binding), holds one conversation per session key for every link that has it open,
// sends snapshots and coalesced patches with one rev per session, keeps the prompt rows, and
// answers requests under the approval rule. The workspace reads Term.session/sessionWhy/request
// from it.
import { posix } from 'node:path';
import type { FeatureLink, FeatureMessage } from '@gjetr-live/engine';
import type { HerdrState, HerdrTerminal } from '@gjetr-live/herdr';
import type { Clock, HostBody } from '@gjetr-live/protocol';
import { MAX_MESSAGE_BYTES } from '@gjetr-live/protocol';
import {
	diffTurn, emptyBase, firstLine, markdownFileReferences, project, utf8Length, WIRE_LIMITS,
	type CodexDecision, type ConversationState, type Item, type PendingRequest, type PromptRow, type SessionInfo, type Turn, type TurnPatch, type WaitingAnswer,
} from '@gjetr-live/conversation';
import type { SessionFeature } from '../herdr/front.ts';
import type { TermExtras } from '../herdr/workspaceFeed.ts';
import { readBindings, type ManagedBinding, type ManagedCodex } from './managed.ts';
import { PromptHeldBack, PromptUnconfirmed } from '@gjetr-live/plugin/queue';
import { HostQueues, type AgentStatus } from './queue.ts';
import type { CodexRequest } from './codexThread.ts';
import { createTranscriptSources } from './sources.ts';
import type { TranscriptSource } from '@gjetr-live/plugin/transcripts';
import { ThreadConversation } from './thread.ts';
import { Track3, type View3 } from './track3.ts';
import { turns3 } from './turns3.ts';
import { MAX_SESSION_SUBS, type SubEndCode, type Turn3 } from '@gjetr-live/protocol/v3';
import { TranscriptConversation, type OpenTiming } from './transcript.ts';
import { claudeCard, codexCard, CODEX_MODES, codexReply, decidable, DECISION_TEXT, denyDecision, lastingDecision, recentTexts, sameWords, sessionInfo, summaryOf, type CodexModels, type CodexSent } from './view.ts';
import type { AppServer, CosThreadSource } from '@gjetr-live/codex';

export const CLAUDE_LABEL = 'obsidian-herdr.session';
export const PATCH_EVERY_MS = 150;
export const LINGER_MS = 30_000;
export const LINGER_BLOCKED_MS = 5 * 60_000;
export const ROW_LAND_MS = 20_000;
export const MAX_OPEN_PER_LINK = 4;
/** How many handed-over promptIds are remembered, to answer a repeat without sending it again. */
export const HANDED_OVER_KEPT = 500;
/** How long engine.* waits for a cold session's source to load. */
export const READY_MS = 8_000;
/** The most pages of a transcript one `session.earlier` reads to fill its answer. */
export const MORE_PAGES = 4;
const SNAPSHOT_BYTES = 192 * 1024;
/** The turns of a snapshot nobody asked a number for (a rotation, a transcript read whole after its tail). */
const SNAPSHOT_TURNS = 20;

export const WHY = {
	plainCodex: 'Codex was started outside Gjetr. Start it as Codex (managed) for the session view.',
	noHook: 'The session view needs the session hook. Install it from Settings.',
	stalePid: 'The session label belongs to a Claude that has stopped. It is written again at its next start or /clear.',
	remoteCodex: 'The session view for Codex on other machines comes later.',
	noServer: 'This Codex agent\'s App Server is not running.',
	tapRequired: 'Answer in the app or the notification',
	cosNoThread: 'The CoS has no Codex thread yet. It is made at the first request.',
	cosReadOnly: 'The CoS session is read-only. Write to the CoS on its line.',
	cosDown: 'The CoS\'s Codex is not running.',
};

export type Target =
	| { via: 'transcript'; key: string; addr: string; machine: string | null; path: string }
	| { via: 'thread'; key: string; addr: string; binding: ManagedBinding }
	| { via: 'draft'; key: string; addr: string; binding: ManagedBinding }
	/** CoS's own Codex thread on the host's App Server (05 §10): shown, never written to. */
	| { via: 'cos'; key: string; addr: string; threadId: string }
	| { via: 'none'; why?: string; agent?: 'claude-code' | 'codex' };

/** The source for one terminal, from its labels and the bindings. */
export function resolveTarget(t: HerdrTerminal, bindings: Map<string, ManagedBinding>): Target {
	const bindingId = t.labels['gjetr.codex'];
	if (bindingId) {
		const b = bindings.get(bindingId);
		if (!b) return { via: 'none', why: WHY.noServer, agent: 'codex' };
		if (!b.local) return { via: 'none', why: WHY.remoteCodex, agent: 'codex' };
		if (b.thread) return { via: 'thread', key: `codex:${b.bindingId}:${b.thread}`, addr: b.tui ?? b.server, binding: b };
		return { via: 'draft', key: `codex:${b.bindingId}:new`, addr: b.server, binding: b };
	}
	const app = t.status?.app ?? '';
	const label = t.labels[CLAUDE_LABEL];
	if (label) {
		let v: { v?: unknown; session?: unknown; pid?: unknown; transcript?: unknown } = {};
		try {
			v = JSON.parse(label) as typeof v;
		} catch {
			/* a broken label is no label */
		}
		if (v.v === 1 && typeof v.session === 'string' && typeof v.transcript === 'string' && v.session && v.transcript) {
			// U2: the label belongs to the Claude that runs now, or it is stale.
			if (typeof v.pid === 'number' && t.fgPid !== null && v.pid !== t.fgPid) return { via: 'none', why: WHY.stalePid, agent: 'claude-code' };
			const slash = t.address.indexOf('/');
			return { via: 'transcript', key: `claude:${v.session}`, addr: t.address, machine: slash > 0 ? t.address.slice(0, slash) : null, path: v.transcript };
		}
	}
	if (app === 'claude-code' || /(^|\/)claude$/.test(t.argv[0] ?? '')) return { via: 'none', why: WHY.noHook, agent: 'claude-code' };
	if (app === 'codex') return { via: 'none', why: WHY.plainCodex, agent: 'codex' };
	return { via: 'none' };
}

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

export interface HostSettings {
	requireTap: boolean;
	/** Park the call after this much quiet (design 06): seconds; 0 = never. */
	parkAfterSec: number;
}

export interface HostSettingsStore {
	get(): HostSettings;
	/** Changes the fields given and keeps the rest. */
	set(v: Partial<HostSettings>): void;
}

export interface SessionDeps {
	herdr: HerdrState;
	request: Request;
	clock: Clock;
	/** For clientUserMessageId `gjetr:<hostId>:<promptId>`. */
	hostId: string;
	connectCodex: (sock: string) => Promise<AppServer>;
	managed: ManagedCodex;
	settings: HostSettingsStore;
	/** ui.focus from a link: the engine's focus line (design 05 §7). */
	focus?: (device: FeatureLink['device'], m: Extract<FeatureMessage, { t: 'ui.focus' }>) => void;
	hook?: (machine: string | null, action: 'check' | 'install') => Promise<Omit<Extract<HostBody, { t: 'claude.hook.state' }>, 't' | 'reqId'>>;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/** Logs one line per cold `session.open` of a transcript: how long its tail and the whole file took (GJETR_LIVE_DEBUG). */
	trace?: boolean;
	/** Terminals the session view may open at all (default: every one). The real check narrows it to its temp folders. */
	allow?: (t: HerdrTerminal) => boolean;
	/** CoS's thread, for the session view on the CoS line (`session.open{addr: <its lineId>}`). */
	cos?: CosThreadSource;
	/**
	 * Design 10: the account a session runs on (`SessionInfo.account`): of its terminal, or of CoS's thread
	 * (`cos`, no terminal). `bind` is called once with a function to call when any answer may have changed.
	 */
	accounts?: SessionAccounts;
	/**
	 * The fused CoS (design 09, ADR-0002): its managed Codex binding with its thread, when the CoS
	 * line runs on one now. The CoS line's session view is then that session, writable like any.
	 */
	cosSession?: () => ManagedBinding | null;
	/**
	 * Where the prompt queue is kept (ADR-0010): the host's state dir. Left out, the host has no queue and
	 * `session.prompt{when: queue}` is refused.
	 */
	queueDir?: string;
	/**
	 * Reads Claude transcripts on the host's own disk (the plugin's LocalTranscriptSource). Left out, the
	 * host's machine is read through hc `file.read` like any other.
	 */
	localTranscripts?: TranscriptSource;
	/** How long a queued prompt handed over waits for its turn to start before the next may go (the plugin's default when left out). */
	queueTurnGraceMs?: number;
}

export interface SessionAccounts {
	of(t: HerdrTerminal | undefined, cos: boolean): string | undefined;
	bind(touch: () => void): void;
}

type Conv = TranscriptConversation | ThreadConversation;
type AnswerResult = { outcome: 'sent' | 'refused' | 'gone' | 'uncertain'; sent?: string; error?: string; code?: string };
export type Receipt = { state: 'sent' | 'unconfirmed' | 'refused'; error?: string; code?: string };

interface Sess {
	key: string;
	target: Exclude<Target, { via: 'none' }>;
	conv: Conv | null;
	rev: number;
	/** What every link with the session open has, by turn id. */
	sent: Map<string, string>;
	sentTurns: Map<string, Turn>;
	sentInfo: string;
	sentPending: string;
	sentRows: string;
	sentEarlier: string;
	sentProblem: string | null;
	rows: PromptRow[];
	rowTimers: Map<string, () => void>;
	links: Set<LinkState>;
	timer: (() => void) | null;
	linger: (() => void) | null;
	codexSent: CodexSent;
	models?: CodexModels;
	removed: Set<string>;
	/**
	 * The session this one became (a draft's thread, a rotation), once dropped: a call that awaited across
	 * the move (a first prompt starts the thread it moves to) finishes its rows there.
	 */
	movedTo?: Sess;
	/** Its protocol 3 subscribers' epoch, rev and diff base (design 11). */
	track3: Track3;
}

interface LinkState {
	link: FeatureLink;
	open: Set<string>;
	/** A protocol 3 link: its subscriptions by session key. */
	subs3?: Map<string, number>;
}

/** How an open was asked for: v1's `session.open` (its reqId), or a protocol 3 subscription. */
type Who = string | { sub: number; epoch?: string; rev?: number };

/** v1's error codes for an open that failed, as a subscription's end. */
const SUB_END: Record<string, SubEndCode> = { 'unknown-terminal': 'unknown-terminal', 'no-session': 'no-session', 'too-many-sessions': 'too-many' };

/**
 * Links whose tap counts as the user's own for `requireTap` (04 §6): paired phones and
 * watches. Links on the host-local token (local mode, the herdr mod, the CLI) count as `cli` here
 * whatever kind they claim: the token is readable by anything running as the same user, CoS too.
 */
const TAP_KINDS = new Set(['phone', 'watch']);

export function createSessionService(d: SessionDeps): SessionFeature & {
	engine: {
		/** The card a terminal shows now, once its source has loaded (a cold session is opened and waited for). */
		pending(addr: string): Promise<PendingRequest | null>;
		/** Every terminal waiting on an answer that the session view can show (or the one at `addr`), with its card. */
		waiting(addr?: string): Promise<Array<{ addr: string; name?: string; request: PendingRequest }>>;
		prompt(addr: string, text: string, origin: 'voice' | 'cos'): Promise<Receipt>;
		/** approve is the lasting option when one is offered (05 §7), the plain one with `once`. */
		answer(addr: string, requestId: string, answer: WaitingAnswer | 'approve' | 'deny', origin: 'voice' | 'cos' | 'cli', opts?: { once?: boolean }): Promise<AnswerResult>;
		read(addr: string): Turn | null;
		/** The first line of the last answer in the terminal's session, once its source has loaded (as `pending`). */
		answerLine(addr: string): Promise<string | null>;
	};
	/** For tests and the CoS hc guard: is this terminal waiting on an answer now? */
	blocked(addr: string): boolean;
} {
	const log = d.log ?? (() => {});
	const transcripts = createTranscriptSources({ request: d.request, herdr: d.herdr, clock: d.clock, ...(d.localTranscripts ? { local: d.localTranscripts } : {}) });
	const sessions = new Map<string, Sess>();
	const links = new Set<LinkState>();
	/** The first answer to a request wins (U120): request id → the epoch it went on. */
	const claims = new Map<string, number>();
	let bindings = readBindings(d.herdr.terminals());
	let touch = () => {};
	const allow = d.allow ?? (() => true);
	const targetOf = (t: HerdrTerminal, b: Map<string, ManagedBinding>): Target => (allow(t) ? resolveTarget(t, b) : { via: 'none' });
	let promptSeq = 0;

	// ---------- targets ----------

	const target = (addr: string): Target => {
		const t = d.herdr.terminal(addr);
		return t && t.state === 'live' ? targetOf(t, bindings) : { via: 'none' };
	};

	const agentOf = (s: Sess): 'claude-code' | 'codex' => (s.target.via === 'transcript' ? 'claude-code' : 'codex');
	const stateOf = (s: Sess): ConversationState => s.conv?.state ?? emptyBase();
	const terminalOf = (s: Sess) => d.herdr.terminal(s.target.addr);
	/** SessionInfo, with the account the session runs on when the host knows it (design 10). */
	const infoOf = (s: Sess): SessionInfo => {
		const info = sessionInfo(agentOf(s), stateOf(s), terminalOf(s), s.models, s.target.via === 'cos');
		const account = d.accounts?.of(s.target.via === 'cos' ? undefined : terminalOf(s), s.target.via === 'cos');
		return account ? { ...info, account } : info;
	};
	// A session's account appeared or changed: its info goes out with the next patch.
	d.accounts?.bind(() => {
		for (const s of sessions.values()) if (s.links.size) schedule(s);
	});
	const working = (s: Sess): boolean => {
		const t = terminalOf(s);
		if (s.conv instanceof ThreadConversation) return s.conv.state.turns.at(-1)?.live ?? false;
		return t?.status?.state === 'working';
	};

	// ---------- the prompt queue (ADR-0010; ./queue.ts) ----------

	/** What a session's queue is kept under: the agent, whatever session it is in now. Null: no queue (CoS). */
	const queueAgent = (tg: Target): string | null =>
		tg.via === 'transcript' ? tg.addr : tg.via === 'thread' || tg.via === 'draft' ? `codex:${tg.binding.bindingId}` : null;
	const targetOfAgent = (agent: string): Exclude<Target, { via: 'none' }> | null => {
		const b = agent.startsWith('codex:') ? bindings.get(agent.slice(6)) : undefined;
		const addr = agent.startsWith('codex:') ? (b ? (b.tui ?? b.server) : null) : agent;
		const t = addr ? d.herdr.terminal(addr) : undefined;
		if (!t || t.state !== 'live') return null;
		const tg = targetOf(t, bindings);
		return tg.via !== 'none' && queueAgent(tg) === agent ? tg : null;
	};
	/** Agents whose queue holds rows: their session stays read, so the queue hears the turn end with no device connected. */
	const queueHeld = new Set<string>();
	const holdForQueue = (agent: string): void => {
		const tg = targetOfAgent(agent);
		if (!tg) return;
		const s = ensure(tg.key, tg);
		s.linger?.();
		s.linger = null;
	};
	const queueStatus = (agent: string): AgentStatus => {
		const tg = targetOfAgent(agent);
		if (!tg || tg.via === 'cos') return 'unknown';
		// A managed Codex with no thread yet: its first prompt starts one.
		if (tg.via === 'draft') return 'idle';
		if (tg.via === 'transcript') {
			const st = d.herdr.terminal(tg.addr)?.status?.state;
			return st === 'working' || st === 'idle' || st === 'done' || st === 'blocked' ? st : 'unknown';
		}
		const s = sessions.get(tg.key);
		if (!s?.conv?.loaded) return 'unknown';
		if (pendingOf(s)) return 'blocked';
		return working(s) ? 'working' : 'idle';
	};
	const queue = d.queueDir === undefined ? null : new HostQueues({
		dir: d.queueDir,
		clock: d.clock,
		log,
		...(d.queueTurnGraceMs !== undefined ? { turnGraceMs: d.queueTurnGraceMs } : {}),
		status: queueStatus,
		hold(agent) {
			queueHeld.add(agent);
			holdForQueue(agent);
			return () => {
				queueHeld.delete(agent);
				const tg = targetOfAgent(agent);
				giveBack(tg ? (sessions.get(tg.key) ?? null) : null);
			};
		},
		async send(agent, row, options) {
			const tg = targetOfAgent(agent);
			if (!tg) throw new Error('The agent is not running.');
			const s = ensure(tg.key, tg);
			s.linger?.();
			s.linger = null;
			try {
				await ready(s);
				// A held row starts a turn of its own; Send now joins the running one, or starts one at rest.
				const when = options.held ? 'now' : working(s) ? 'steer' : 'now';
				addRow(s, row.promptId, row.text, row.by ?? 'queue');
				const r = await sendPrompt(s, row.text, row.promptId, when);
				const now = current(s);
				if (r.state !== 'refused') handOver(row.promptId);
				if (r.state === 'sent') return setRow(now, row.promptId, { state: 'sent' });
				// Not sent, or not known to be: the queue keeps the row and says which.
				now.rows = now.rows.filter((x) => x.promptId !== row.promptId);
				schedule(now);
				if (r.state === 'unconfirmed') throw new PromptUnconfirmed('The agent has not confirmed it got this prompt.', row.promptId);
				if (options.held && (r.code === 'busy' || r.code === 'blocked')) throw new PromptHeldBack(r.error ?? 'The agent is not ready.');
				throw new Error(r.error ?? 'Not sent.');
			} finally {
				giveBack(current(s));
			}
		},
		delivered(agent, row) {
			const tg = targetOfAgent(agent);
			const s = tg ? sessions.get(tg.key) : undefined;
			if (!s?.conv) return false;
			if (s.conv instanceof ThreadConversation) return s.conv.thread.landed.has(`gjetr:${d.hostId}:${row.promptId}`);
			return recentTexts(stateOf(s)).some((t) => sameWords(t, row.text));
		},
		changed(agent) {
			for (const s of sessions.values()) if (queueAgent(s.target) === agent) schedule(s);
		},
	});
	/** The session changed, or its agent's status may have: the queue reads it again. */
	const pokeQueue = (s: Sess): void => {
		const agent = queue ? queueAgent(s.target) : null;
		if (agent && queueHeld.has(agent)) queue!.poke(agent);
	};

	function ensure(key: string, tg: Exclude<Target, { via: 'none' }>): Sess {
		let s = sessions.get(key);
		if (s) {
			s.target = tg;
			return s;
		}
		s = {
			key, target: tg, conv: null, rev: 0, sent: new Map(), sentTurns: new Map(), sentInfo: '', sentPending: 'null', sentRows: '[]', sentEarlier: '0', sentProblem: null,
			rows: [], rowTimers: new Map(), links: new Set(), timer: null, linger: null, codexSent: new Map(), removed: new Set(), track3: new Track3(),
		};
		sessions.set(key, s);
		const sess = s;
		const changed = (c: { type: string }) => {
			if (c.type === 'replaced') {
				// Rows that landed in what was read go before the snapshot shows them twice.
				landRows(sess);
				sess.sent.clear();
				sess.sentTurns.clear();
				// Every link gets the whole session again, at the next rev.
				sess.rev++;
				sess.track3.dirty();
				for (const ls of sess.links) whole(ls, sess);
				afterChange(sess);
				return;
			}
			schedule(sess);
		};
		if (tg.via === 'transcript') {
			const { machine, path } = tg;
			s.conv = new TranscriptConversation({
				source: transcripts.for(machine), empty: () => transcripts.empty(machine, path), trouble: transcripts.trouble(machine, path), path, clock: d.clock, changed,
				// One line per cold open, for the trace of how long a session takes to show.
				...(d.trace ? { opened: (t: OpenTiming) => log('info', `session.open ${key} on ${machine ?? 'this machine'}: tail ${t.tailMs} ms, ${t.settleMs === null ? 'whole in the tail' : `settle ${t.settleMs} ms`}, ${t.bytes} bytes, ${t.turns} turns (${t.held} held)`) } : {}),
			});
		} else if (tg.via === 'thread') {
			s.conv = new ThreadConversation({ sock: tg.binding.sock, threadId: tg.binding.thread!, gen: tg.binding.gen, clock: d.clock, connect: d.connectCodex, changed, log });
			void loadModels(s);
		} else if (tg.via === 'cos' && d.cos) {
			const cos = d.cos;
			const connect = async () => {
				const as = cos.appServer();
				if (!as || as.ended) throw new Error(WHY.cosDown);
				return as;
			};
			s.conv = new ThreadConversation({ sock: '', threadId: tg.threadId, gen: 0, clock: d.clock, connect, changed, log, borrowed: true });
		}
		return s;
	}

	/** The CoS line's session view, or why there is none. */
	function cosTarget(): Target {
		const fused = d.cosSession?.();
		if (fused?.thread) return { via: 'thread', key: `codex:${fused.bindingId}:${fused.thread}`, addr: fused.tui ?? fused.server, binding: fused };
		const id = d.cos?.threadId();
		if (!d.cos || !id) return { via: 'none', why: WHY.cosNoThread, agent: 'codex' };
		return { via: 'cos', key: `cos:${id}`, addr: d.cos.lineId, threadId: id };
	}

	/** CoS's session view is read-only: its turns come from the engine's queue, not from the view. */
	function readOnly(ls: LinkState, reqId: string, s: Sess): boolean {
		if (s.target.via !== 'cos') return false;
		err(ls, reqId, 'unsupported', WHY.cosReadOnly);
		return true;
	}

	async function loadModels(s: Sess): Promise<void> {
		if (!(s.conv instanceof ThreadConversation)) return;
		for (let i = 0; i < 10 && !s.conv.connected; i++) await new Promise((r) => d.clock.after(500, () => r(undefined)));
		try {
			const r = await s.conv.request<{ data?: Array<{ id?: string; model?: string; displayName?: string; supportedReasoningEfforts?: Array<{ reasoningEffort?: string } | string> }> }>('model/list', {});
			s.models = {
				models: (r?.data ?? []).map((m) => ({
					id: String(m.model ?? m.id ?? ''),
					label: String(m.displayName ?? m.model ?? m.id ?? ''),
					efforts: (m.supportedReasoningEfforts ?? []).map((e) => (typeof e === 'string' ? e : String(e.reasoningEffort ?? ''))).filter(Boolean),
				})).filter((m) => m.id),
			};
			schedule(s);
		} catch {
			/* the picker stays without options */
		}
	}

	function release(s: Sess): void {
		if (s.links.size || s.linger) return;
		// Its queue holds rows: it stays read until they are gone.
		if (queueHeld.has(queueAgent(s.target) ?? '')) return;
		const t = terminalOf(s);
		const wait = t?.status?.state === 'blocked' ? LINGER_BLOCKED_MS : LINGER_MS;
		s.linger = d.clock.after(wait, () => {
			s.linger = null;
			if (s.links.size) return;
			if (terminalOf(s)?.status?.state === 'blocked') return release(s);
			drop(s);
		});
	}

	/** The session `s` is now: itself, or the one it moved to while a call awaited. */
	function current(s: Sess): Sess {
		let c = s;
		while (sessions.get(c.key) !== c && c.movedTo) c = c.movedTo;
		return c;
	}

	function drop(s: Sess): void {
		s.conv?.close();
		s.timer?.();
		s.linger?.();
		for (const c of s.rowTimers.values()) c();
		sessions.delete(s.key);
	}

	// ---------- projection, snapshots, patches ----------

	function projected(s: Sess): Turn[] {
		const st = stateOf(s);
		const t = terminalOf(s);
		const waiting = pendingOf(s);
		const waitingCallId = waiting && waiting.request?.itemId ? waiting.request.itemId : waiting?.card.kind !== 'codex-command' && waiting?.card.id && !waiting.card.id.startsWith('hc:') ? waiting.card.id : undefined;
		const work = s.conv instanceof ThreadConversation ? undefined : t?.status ? t.status.state === 'working' || t.status.state === 'blocked' : undefined;
		return project(st, 'all', { limits: WIRE_LIMITS, ...(work !== undefined ? { working: work } : {}), ...(waitingCallId ? { waitingCallId } : {}) });
	}

	function pendingOf(s: Sess): { card: PendingRequest; request?: CodexRequest } | null {
		const voice = !d.settings.get().requireTap;
		if (s.conv instanceof ThreadConversation && s.target.via === 'thread') {
			const p = codexCard(s.conv.thread, s.target.binding.bindingId, voice, s.codexSent);
			// Codex replays only unanswered requests: the same id on a newer epoch means our answer never
			// landed, so its claim and sent mark go and the card is open again.
			const sent = p ? s.codexSent.get(p.card.id) : undefined;
			if (p && sent && sent.epoch !== p.request.epoch) {
				s.codexSent.delete(p.card.id);
				claims.delete(p.card.id);
				return codexCard(s.conv.thread, s.target.binding.bindingId, voice, s.codexSent);
			}
			return p;
		}
		if (s.conv instanceof TranscriptConversation) {
			const t = terminalOf(s);
			const card = t ? claudeCard(s.conv.state, t, voice) : null;
			return card ? { card } : null;
		}
		return null;
	}

	function rowsOf(s: Sess): PromptRow[] {
		const inAgent: PromptRow[] = s.conv instanceof TranscriptConversation
			? s.conv.inAgent.map((q, i) => ({ promptId: `in-agent:${i}:${q.at}`, text: q.text.slice(0, WIRE_LIMITS.text), state: 'in-agent' as const, at: q.at || new Date(d.clock.now()).toISOString() }))
			: [];
		// The host's queue: one per agent, the same rows in every session of it and on every link.
		const agent = queue ? queueAgent(s.target) : null;
		const queued = agent ? queue!.rows(agent).filter((q) => !s.rows.some((r) => r.promptId === q.promptId)) : [];
		return [...s.rows, ...queued, ...inAgent];
	}

	function earlierOf(s: Sess, firstIndex: number): number | 'unknown' {
		const st = stateOf(s);
		if (s.conv instanceof ThreadConversation && s.conv.thread.moreBefore) return 'unknown';
		// Opened on its tail: the turns before it are read next, and counted then.
		if (s.conv instanceof TranscriptConversation && s.conv.earlierUnknown) return 'unknown';
		return st.earlierIds.length + firstIndex;
	}

	function problemOf(s: Sess): string | null {
		if (s.target.via === 'draft') return null;
		return s.conv?.problem ?? null;
	}

	/** Where a snapshot of `want` turns starts: newest first until the turns asked for or 192 KiB. */
	function snapshotFrom(all: readonly Turn[], want: number): number {
		let bytes = 0;
		let from = all.length;
		while (from > 0 && all.length - from < want) {
			const b = utf8Length(JSON.stringify(all[from - 1]));
			if (bytes + b > SNAPSHOT_BYTES && from < all.length) break;
			bytes += b;
			from--;
		}
		return from;
	}

	function snapshot(s: Sess, reqId?: string, want = SNAPSHOT_TURNS, replaces?: string): HostBody {
		const all = projected(s);
		const from = snapshotFrom(all, want);
		const turns = all.slice(from);
		for (const t of all) {
			s.sent.set(t.id, JSON.stringify(t));
			s.sentTurns.set(t.id, t);
		}
		const info = infoOf(s);
		const pending = pendingOf(s)?.card ?? null;
		const rows = rowsOf(s);
		s.sentInfo = JSON.stringify(info);
		s.sentPending = JSON.stringify(pending);
		s.sentRows = JSON.stringify(rows);
		s.sentEarlier = JSON.stringify(earlierOf(s, 0));
		s.sentProblem = problemOf(s);
		return {
			t: 'session.snapshot',
			...(reqId ? { reqId } : {}),
			sessionKey: s.key,
			...(replaces ? { replaces } : {}),
			addr: s.target.addr,
			agent: agentOf(s),
			rev: s.rev,
			info,
			turns,
			earlier: earlierOf(s, from),
			pending,
			rows,
			...(s.sentProblem ? { problem: s.sentProblem.slice(0, 400) } : {}),
		} as HostBody;
	}

	function schedule(s: Sess): void {
		if (!s.timer) {
			s.timer = d.clock.after(PATCH_EVERY_MS, () => {
				s.timer = null;
				flush(s);
			});
		}
		pokeQueue(s);
	}

	function flush(s: Sess): void {
		landRows(s);
		const v3 = [...s.links].filter((ls) => ls.subs3);
		if (!v3.length) s.track3.dirty();
		else {
			const p = s.track3.patch(view3(s));
			if (p) for (const ls of v3) ls.link.v3!.sub(ls.subs3!.get(s.key)!, 'sub.patch', s.track3.epoch, s.track3.rev, p);
		}
		if (v3.length === s.links.size) {
			// No v1 viewer: only the workspace's request and the row timers care.
			afterChange(s);
			s.sent.clear();
			s.sentTurns.clear();
			return;
		}
		const all = projected(s);
		const now = new Map(all.map((t) => [t.id, t] as const));
		const turns: TurnPatch[] = [];
		for (const t of all) {
			const json = JSON.stringify(t);
			if (s.sent.get(t.id) === json) continue;
			const p = diffTurn(s.sentTurns.get(t.id), t);
			if (p) turns.push(p);
			s.sent.set(t.id, json);
			s.sentTurns.set(t.id, t);
		}
		const removed = [...s.sent.keys()].filter((id) => !now.has(id));
		for (const id of removed) {
			s.sent.delete(id);
			s.sentTurns.delete(id);
		}
		const info = infoOf(s);
		const infoJson = JSON.stringify(info);
		const pending = pendingOf(s)?.card ?? null;
		const pendingJson = JSON.stringify(pending);
		const rows = rowsOf(s);
		const rowsJson = JSON.stringify(rows);
		const firstHeld = 0;
		const earlier = earlierOf(s, firstHeld);
		const earlierJson = JSON.stringify(earlier);
		const problem = problemOf(s);
		const body: Record<string, unknown> = { t: 'session.patch', sessionKey: s.key };
		if (turns.length) body.turns = turns;
		if (removed.length) body.removed = removed;
		if (infoJson !== s.sentInfo) body.info = info;
		if (pendingJson !== s.sentPending) body.pending = pending;
		if (rowsJson !== s.sentRows) body.rows = rows;
		if (earlierJson !== s.sentEarlier) body.earlier = earlier;
		if (problem !== s.sentProblem) body.problem = problem ? problem.slice(0, 400) : null;
		const pendingChanged = pendingJson !== s.sentPending;
		s.sentInfo = infoJson;
		s.sentPending = pendingJson;
		s.sentRows = rowsJson;
		s.sentEarlier = earlierJson;
		s.sentProblem = problem;
		if (Object.keys(body).length > 2) {
			s.rev++;
			body.rev = s.rev;
			let out = body as HostBody;
			// A patch over the frame limit becomes a new snapshot (4.7).
			if (utf8Length(JSON.stringify(out)) > MAX_MESSAGE_BYTES) out = snapshot(s);
			for (const ls of s.links) if (!ls.subs3) ls.link.send(out);
		}
		if (pendingChanged) touch();
	}

	/** After a change without viewers: the workspace's Term.request. */
	function afterChange(s: Sess): void {
		pokeQueue(s);
		const json = JSON.stringify(pendingOf(s)?.card ?? null);
		if (json !== s.sentPending) {
			s.sentPending = json;
			touch();
		}
	}

	// ---------- prompt rows (4.4) ----------

	/**
	 * The prompts handed to an agent lately, by promptId. A client that lost the ack sends the same id again
	 * (U100): it is acked and not sent a second time.
	 */
	const handedOver = new Set<string>();
	function handOver(promptId: string): void {
		handedOver.delete(promptId);
		handedOver.add(promptId);
		if (handedOver.size > HANDED_OVER_KEPT) handedOver.delete(handedOver.values().next().value!);
	}

	function addRow(s: Sess, promptId: string, text: string, by: string): PromptRow {
		const row: PromptRow = { promptId, text: text.slice(0, WIRE_LIMITS.text), ...(text.length > WIRE_LIMITS.text ? { cut: { omitted: text.length - WIRE_LIMITS.text } } : {}), state: 'sending', by, at: new Date(d.clock.now()).toISOString() };
		s.rows = [...s.rows.filter((r) => r.promptId !== promptId), row];
		schedule(s);
		return row;
	}

	function setRow(s: Sess, promptId: string, change: Partial<PromptRow>): void {
		s.rows = s.rows.map((r) => (r.promptId === promptId ? { ...r, ...change } : r));
		if (change.state === 'sent' || change.state === 'unconfirmed') {
			s.rowTimers.get(promptId)?.();
			s.rowTimers.set(promptId, d.clock.after(ROW_LAND_MS, () => {
				s.rowTimers.delete(promptId);
				// Not landed in 20 s: the row goes; the terminal shows what the agent got (ADR-0003).
				if (s.rows.find((r) => r.promptId === promptId)?.state === 'sent') {
					s.rows = s.rows.filter((r) => r.promptId !== promptId);
					schedule(s);
				}
			}));
		}
		schedule(s);
	}

	function landRows(s: Sess): void {
		if (!s.rows.length || !s.conv) return;
		const landedIds = s.conv instanceof ThreadConversation ? s.conv.thread.landed : null;
		const texts = recentTexts(stateOf(s));
		const keep = s.rows.filter((r) => {
			if (r.state !== 'sent' && r.state !== 'unconfirmed') return true;
			if (landedIds?.has(`gjetr:${d.hostId}:${r.promptId}`)) return false;
			if (!landedIds && texts.some((t) => sameWords(t, r.text))) return false;
			return true;
		});
		if (keep.length !== s.rows.length) {
			for (const r of s.rows) if (!keep.includes(r)) {
				s.rowTimers.get(r.promptId)?.();
				s.rowTimers.delete(r.promptId);
			}
			s.rows = keep;
		}
	}

	// ---------- control (5.4) ----------

	async function sendPrompt(s: Sess, text: string, promptId: string, when: 'now' | 'steer'): Promise<Receipt> {
		const clientId = `gjetr:${d.hostId}:${promptId}`;
		if (s.target.via === 'draft') {
			if (when === 'steer') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
			const b = s.target.binding;
			const space = b.scope.startsWith('space:') ? b.scope.slice(6) : undefined;
			try {
				await d.managed.first(b, text, clientId, space);
				return { state: 'sent' };
			} catch (e) {
				return { state: 'refused', error: e instanceof Error ? e.message : String(e) };
			}
		}
		if (s.conv instanceof ThreadConversation) {
			const conv = s.conv;
			const live = conv.state.turns.at(-1);
			const input = [{ type: 'text', text, text_elements: [] }];
			if (when === 'now') {
				if (live?.live) return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
				try {
					await conv.request('turn/start', { input, clientUserMessageId: clientId }, 30_000);
					return { state: 'sent' };
				} catch (e) {
					return /timeout|no answer|ended|closed/i.test(String(e)) ? { state: 'unconfirmed' } : { state: 'refused', error: String(e instanceof Error ? e.message : e) };
				}
			}
			if (!live?.live) return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
			try {
				await conv.request('turn/steer', { expectedTurnId: live.id, input, clientUserMessageId: clientId }, 30_000);
				return { state: 'sent' };
			} catch (e) {
				return /timeout|no answer|ended|closed/i.test(String(e)) ? { state: 'unconfirmed' } : { state: 'refused', code: /no active turn/i.test(String(e)) ? 'not-working' : undefined, error: String(e instanceof Error ? e.message : e) } as Receipt;
			}
		}
		// Claude through the terminal (HcClaudeControl).
		const t = terminalOf(s);
		const st = t?.status?.state;
		if (st === 'blocked') return { state: 'refused', code: 'blocked', error: 'The agent is waiting on an answer.' };
		if (when === 'now' && st === 'working') return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
		if (when === 'steer' && st !== 'working') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		try {
			await d.request('terminal.send', { terminal: s.target.addr, text, ...(when === 'now' && st === 'idle' ? { if: 'idle' } : {}) });
			return { state: 'sent' };
		} catch (e) {
			const error = e instanceof Error ? e.message : String(e);
			const kind = (e as { kind?: unknown } | null)?.kind;
			// hc took the request and its answer never came: the terminal may have the words.
			if (kind === 'timeout' || kind === 'disconnected') return { state: 'unconfirmed', error };
			// The agent started working, or asked something, between the look at its status and the send: nothing was typed.
			if (kind === 'status_mismatch') return { state: 'refused', code: 'busy', error };
			if (kind === 'blocked') return { state: 'refused', code: 'blocked', error };
			return { state: 'refused', error };
		}
	}

	async function interrupt(s: Sess): Promise<void> {
		if (s.conv instanceof ThreadConversation) {
			const live = s.conv.state.turns.at(-1);
			if (!live?.live) return;
			await s.conv.request('turn/interrupt', { turnId: live.id }).catch((e: unknown) => {
				if (!/no active turn/i.test(String(e))) throw e;
			});
			return;
		}
		await d.request('terminal.interrupt', { terminal: s.target.addr });
	}

	/** One answer to the request shown now. `requestId` must still be it; the first claim wins (U120). */
	async function answer(s: Sess, requestId: string, a: WaitingAnswer): Promise<AnswerResult> {
		const p = pendingOf(s);
		if (!p || p.card.id !== requestId) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		if (p.card.kind !== 'codex-command' || !p.request || !(s.conv instanceof ThreadConversation)) {
			return { outcome: 'refused', code: 'unsupported', error: 'Answering this request from here comes later. Answer in the terminal.' };
		}
		if (a.t !== 'codex') return { outcome: 'refused', code: 'unsupported', error: 'Wrong kind of answer for a Codex command.' };
		if (!p.card.decisions.includes(a.decision)) return { outcome: 'refused', code: 'unsupported', error: `Codex does not offer ${a.decision} here.` };
		if (p.card.state !== 'open' || claims.has(requestId)) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		const reply = codexReply(p.request, a.decision);
		if (!reply) return { outcome: 'refused', code: 'unsupported', error: `Codex does not offer ${a.decision} here.` };
		// Claimed only once the answer really went out; a link that is down leaves the request open.
		if (!s.conv.reply(p.request, reply)) return { outcome: 'refused', code: 'unavailable', error: 'The link to Codex is down. The answer was not sent; try again.' };
		claims.set(requestId, p.request.epoch);
		s.codexSent.set(requestId, { state: 'sent', epoch: p.request.epoch });
		schedule(s);
		touch();
		return { outcome: 'sent', sent: DECISION_TEXT[a.decision] };
	}

	// ---------- herdr changes: rotation, exits, pokes ----------

	// A new CoS thread (the old one could not be resumed): its links move over, as on a rotation.
	const unwatchCos = d.cos?.onThread(() => {
		const now = cosTarget();
		for (const s of [...sessions.values()]) {
			if (s.target.via !== 'cos' || (now.via === 'cos' && now.key === s.key)) continue;
			for (const ls of [...s.links]) {
				ls.open.delete(s.key);
				s.links.delete(ls);
				if (now.via !== 'cos') {
					closed(ls, s.key, 'switched');
					continue;
				}
				const next = ensure(now.key, now);
				next.links.add(ls);
				ls.open.add(next.key);
				next.linger?.();
				next.linger = null;
				moveSub(ls, s.key, next.key);
				whole(ls, next, s.key);
			}
			drop(s);
		}
	});

	const unwatch = d.herdr.watch((c) => {
		bindings = readBindings(d.herdr.terminals());
		const touched = new Set(c.reset ? [...sessions.values()].map((s) => s.target.addr) : [...c.terms, ...c.removed]);
		for (const s of [...sessions.values()]) {
			if (s.target.via === 'cos') continue; // not a terminal: rotates through cos.onThread
			const addrs = new Set([s.target.addr, ...(s.target.via !== 'transcript' ? [s.target.binding.server, s.target.binding.tui ?? ''] : [])]);
			if (![...addrs].some((a) => touched.has(a)) && !c.reset) continue;
			const now = s.target.via === 'transcript' ? target(s.target.addr) : rebind(s);
			if (now.via !== 'none' && now.key === s.key) {
				s.target = now;
				if (s.conv instanceof TranscriptConversation) s.conv.poke();
				schedule(s);
				continue;
			}
			// The key changed (rotation) or the source is gone.
			const draftToThread = s.target.via === 'draft' && now.via === 'thread';
			const sameAgent = now.via !== 'none' && (now.via === 'transcript') === (s.target.via === 'transcript');
			const follows = now.via !== 'none' && (s.target.via === 'transcript' ? sameAgent : draftToThread);
			// The same agent in its next session: its links and its rows go there. A row still `sending` (the
			// first prompt, whose send starts the thread) is finished there by the call that sent it.
			const next = follows && (s.links.size || s.rows.length) ? ensure(now.key, now) : null;
			if (next) {
				next.linger?.();
				next.linger = null;
				const moved = s.rows.filter((r) => !next.rows.some((x) => x.promptId === r.promptId));
				next.rows = [...next.rows, ...moved];
				// A row already sent keeps its time to land.
				for (const r of moved) if (r.state === 'sent' || r.state === 'unconfirmed') setRow(next, r.promptId, { state: r.state });
				s.movedTo = next;
			}
			for (const ls of [...s.links]) {
				ls.open.delete(s.key);
				s.links.delete(ls);
				if (next) {
					next.links.add(ls);
					ls.open.add(next.key);
					moveSub(ls, s.key, next.key);
					whole(ls, next, s.key);
				} else {
					const reason = now.via === 'none' ? (d.herdr.terminal(s.target.addr)?.state === 'live' ? 'no-session' : 'exited') : 'switched';
					closed(ls, s.key, reason);
				}
			}
			drop(s);
			if (next && !next.links.size) release(next);
		}
		// Blocked agents with a session view keep their source open for the notification (4.8).
		for (const addr of touched) {
			const t = d.herdr.terminal(addr);
			if (t?.status?.state !== 'blocked') continue;
			const tg = targetOf(t, bindings);
			if (tg.via === 'transcript' || tg.via === 'thread') {
				const s = ensure(tg.key, tg);
				if (s.conv instanceof TranscriptConversation) s.conv.poke();
				release(s);
			}
		}
		// Agents with queued prompts: their session is held (a rotated one, the new one), and the queue reads the status again.
		for (const agent of [...queueHeld]) {
			holdForQueue(agent);
			queue?.poke(agent);
		}
	});

	function rebind(s: Sess): Target {
		if (s.target.via === 'transcript') return target(s.target.addr);
		if (s.target.via === 'cos') return cosTarget();
		const b = bindings.get(s.target.binding.bindingId);
		if (!b) return { via: 'none' };
		return targetOf(d.herdr.terminal(b.tui ?? b.server)!, bindings);
	}

	// ---------- links ----------

	const err = (ls: LinkState, reqId: string, code: string, message: string) => ls.link.send({ t: 'error', reqId, code, message: message.slice(0, 400), fatal: false });

	function failOpen(ls: LinkState, who: Who, code: string, message: string): void {
		if (typeof who === 'string') return err(ls, who, code, message);
		ls.link.v3!.end(who.sub, SUB_END[code] ?? 'host', message.slice(0, 400));
	}

	// ---------- protocol 3 (design 11, section 4.2) ----------

	/** The plugin's turns of `s` as protocol 3 carries them, numbered as v1's are. */
	function projected3(s: Sess): Turn3[] {
		const conv = s.conv;
		if (!conv) return [];
		const before = stateOf(s).earlierIds.length;
		const t = terminalOf(s);
		if (conv instanceof ThreadConversation) {
			return turns3(conv.thread.thread.turns, { agent: 'codex', before, promptImages: (id) => conv.thread.promptImages(id) });
		}
		const working = t?.status ? t.status.state === 'working' || t.status.state === 'blocked' : undefined;
		return turns3(conv.pluginTurns, { agent: 'claude-code', before, ...(working !== undefined ? { working } : {}) });
	}

	function view3(s: Sess): View3 {
		return {
			key: s.key,
			addr: s.target.addr,
			agent: agentOf(s),
			info: infoOf(s),
			turns: projected3(s),
			earlier: (i) => earlierOf(s, i),
			pending: pendingOf(s)?.card ?? null,
			rows: rowsOf(s),
			problem: problemOf(s),
		};
	}

	/** The whole session to one link: v1's snapshot, or a protocol 3 `sub.snap` at the session's rev. */
	function whole(ls: LinkState, s: Sess, replaces?: string): void {
		if (!ls.subs3) return void ls.link.send(snapshot(s, undefined, 20, replaces));
		const sub = ls.subs3.get(s.key);
		if (sub === undefined) return;
		const body = s.track3.snapshot(view3(s), SNAPSHOT_TURNS, SNAPSHOT_BYTES, replaces);
		ls.link.v3!.sub(sub, 'sub.snap', s.track3.epoch, s.track3.rev, body);
	}

	/** The session is gone for this link (v1's session.closed; a protocol 3 subscription's end). */
	function closed(ls: LinkState, key: string, reason: 'no-session' | 'exited' | 'switched'): void {
		if (!ls.subs3) return void ls.link.send({ t: 'session.closed', sessionKey: key, reason });
		const sub = ls.subs3.get(key);
		ls.subs3.delete(key);
		if (sub !== undefined) ls.link.v3!.end(sub, reason);
	}

	/** A rotation: the link's subscription follows the agent to its next session. */
	function moveSub(ls: LinkState, from: string, to: string): void {
		const sub = ls.subs3?.get(from);
		if (sub === undefined) return;
		ls.subs3!.delete(from);
		ls.subs3!.set(to, sub);
	}

	/** Turns a load brought in front of `oldest`: paged to, never patched, in protocol 3's base too. */
	function sentInFront3(s: Sess, oldest: string | undefined): void {
		const all = projected3(s);
		s.track3.sentAlready(all.slice(0, Math.max(0, all.findIndex((x) => x.id === oldest))));
	}

	function sessionFor(ls: LinkState, reqId: string, key: string): Sess | null {
		const s = sessions.get(key);
		if (!s || !ls.open.has(key)) {
			err(ls, reqId, 'stale', `Session ${key} is not open.`);
			return null;
		}
		return s;
	}

	function openSession(ls: LinkState, reqId: Who, addr: string, turns = 20): void {
		const isCos = (!!d.cos || !!d.cosSession) && addr === (d.cos?.lineId ?? 'cos');
		const t = isCos ? undefined : d.herdr.terminal(addr);
		if (!isCos && (!t || t.state !== 'live')) return failOpen(ls, reqId, 'unknown-terminal', `Could not find ${addr}.`);
		const tg = isCos ? cosTarget() : targetOf(t!, bindings);
		if (tg.via === 'none') return failOpen(ls, reqId, 'no-session', tg.why ?? 'No session view for this terminal.');
		const max = ls.subs3 ? MAX_SESSION_SUBS : MAX_OPEN_PER_LINK;
		if (!ls.open.has(tg.key) && ls.open.size >= max) return failOpen(ls, reqId, 'too-many-sessions', `At most ${max} open sessions per link.`);
		if (typeof reqId !== 'string') {
			// One subscription per session and link: another for the same session takes its place.
			const had = ls.subs3!.get(tg.key);
			if (had !== undefined && had !== reqId.sub) ls.link.v3!.end(had, 'switched');
			ls.subs3!.set(tg.key, reqId.sub);
		}
		const s = ensure(tg.key, tg);
		s.linger?.();
		s.linger = null;
		if (s.conv && !s.conv.loaded && !s.links.has(ls)) {
			// A cold session still reading its source (a long transcript takes seconds): the snapshot waits for
			// it, up to READY_MS, so the view opens on its turns rather than on "no turns yet" until a patch
			// brings them. The link joins only then, so no patch reaches it before its snapshot.
			ls.open.add(s.key);
			if (s.conv instanceof TranscriptConversation) s.conv.setLive(true);
			const end = d.clock.now() + READY_MS;
			const wait = (): void => {
				if (!ls.open.has(s.key)) return; // closed meanwhile
				// Released by its last other viewer meanwhile: open it again.
				if (sessions.get(s.key) !== s) return openSession(ls, reqId, addr, turns);
				if (s.conv && !s.conv.loaded && !s.conv.problem && d.clock.now() < end) {
					d.clock.after(100, wait);
					return;
				}
				joinSession(ls, reqId, s, turns);
			};
			wait();
			return;
		}
		joinSession(ls, reqId, s, turns);
	}

	function joinSession(ls: LinkState, reqId: Who, s: Sess, turns: number): void {
		if (s.timer) {
			// The others get what is pending first, so the joiner starts at the same rev.
			s.timer();
			s.timer = null;
			flush(s);
		}
		s.links.add(ls);
		ls.open.add(s.key);
		if (s.conv instanceof TranscriptConversation) s.conv.setLive(true);
		if (typeof reqId === 'string') return void ls.link.send(snapshot(s, reqId, Math.min(50, Math.max(1, turns))));
		// A resumed subscription that holds this epoch and rev has it all: nothing goes.
		if (!s.track3.holds(reqId.epoch, reqId.rev)) whole(ls, s);
	}

	function closeSession(ls: LinkState, key: string): void {
		ls.open.delete(key);
		ls.subs3?.delete(key);
		const s = sessions.get(key);
		if (!s) return;
		s.links.delete(ls);
		if (!s.links.size) {
			if (s.conv instanceof TranscriptConversation) s.conv.setLive(false);
			release(s);
		}
	}

	async function earlier(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.earlier' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		// A transcript opened on its tail is being read whole: `before` is found among the ids that read gives.
		if (s.conv instanceof TranscriptConversation && s.conv.earlierUnknown) {
			await s.conv.settled();
			if (sessions.get(s.key) !== s || !ls.open.has(s.key)) return;
		}
		let all = projected(s);
		let i = all.findIndex((t) => t.id === m.before);
		// The page reaches past the turns held (a page of the transcript: 100 turns, or 16 MiB, which a few long
		// turns fill): one more is read, and another while that brought too few, a handful at the most.
		for (let n = 0; n < MORE_PAGES && i >= 0 && i < m.turns && s.conv instanceof TranscriptConversation && stateOf(s).earlierIds.length; n++) {
			const held = all.length;
			const oldest = all[0]?.id;
			await s.conv.more().catch(() => {});
			if (sessions.get(s.key) !== s) return;
			all = projected(s);
			// The turns it brought in front are paged to, never patched; and how many the host holds is not the
			// phone's count. A turn the read brought at the end (the file grew meanwhile) is a change like any other.
			for (const t of all.slice(0, Math.max(0, all.findIndex((x) => x.id === oldest)))) if (!s.sent.has(t.id)) {
				s.sent.set(t.id, JSON.stringify(t));
				s.sentTurns.set(t.id, t);
			}
			s.sentEarlier = JSON.stringify(earlierOf(s, 0));
			sentInFront3(s, oldest);
			schedule(s);
			if (!ls.open.has(s.key)) return;
			i = all.findIndex((t) => t.id === m.before);
			if (all.length <= held) break;
		}
		if (i >= 0 && i < m.turns && s.conv instanceof ThreadConversation && s.conv.thread.moreBefore) {
			const oldest = all[0]?.id;
			await s.conv.loadEarlier(Math.min(50, m.turns)).catch(() => {});
			all = projected(s);
			// The turns in front are paged to; no patch carries them. One that started meanwhile is a change.
			for (const t of all.slice(0, Math.max(0, all.findIndex((x) => x.id === oldest)))) if (!s.sent.has(t.id)) {
				s.sent.set(t.id, JSON.stringify(t));
				s.sentTurns.set(t.id, t);
			}
			sentInFront3(s, oldest);
			i = all.findIndex((t) => t.id === m.before);
		}
		if (ls.subs3) {
			// The same turns as protocol 3 carries them (the same ids, in the same order).
			const all3 = projected3(s);
			if (i < 0) return ls.link.v3!.rep(m.reqId, { sessionKey: s.key, turns: [], earlier: earlierOf(s, Track3.from(all3, SNAPSHOT_TURNS, SNAPSHOT_BYTES)) });
			const from = Math.max(0, i - Math.min(50, m.turns));
			return ls.link.v3!.rep(m.reqId, { sessionKey: s.key, turns: all3.slice(from, i), earlier: earlierOf(s, from) });
		}
		if (i < 0) {
			// `before` names no turn any more: the turn a tail began in the middle of, which the whole read gave
			// its own id. The client has that read's snapshot by now; the answer is no turns and that snapshot's count.
			return void ls.link.send({ t: 'session.page', reqId: m.reqId, sessionKey: s.key, turns: [], earlier: earlierOf(s, snapshotFrom(all, SNAPSHOT_TURNS)) });
		}
		const from = Math.max(0, i - Math.min(50, m.turns));
		ls.link.send({ t: 'session.page', reqId: m.reqId, sessionKey: s.key, turns: all.slice(from, i), earlier: earlierOf(s, from) });
	}

	async function onPrompt(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.prompt' }>, by: string): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		// The same prompt again: the agent has it, or is getting it now (the queue knows its own rows by their id).
		if (handedOver.has(m.promptId) || s.rows.some((r) => r.promptId === m.promptId && r.state === 'sending')) return ls.link.send({ t: 'ack', reqId: m.reqId });
		if (m.when === 'queue') {
			const agent = queueAgent(s.target);
			if (!queue || !agent) return err(ls, m.reqId, 'unsupported', 'This session has no queue.');
			// Held on the host: it goes when the agent is at rest, at once if it is now. The same id again is the same row.
			queue.add(agent, m.promptId, m.text, by);
			schedule(s);
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		addRow(s, m.promptId, m.text, by);
		const r = await sendPrompt(s, m.text, m.promptId, m.when);
		// A draft's first prompt starts its thread: the row is in the thread's session by now.
		const now = current(s);
		if (r.state === 'refused') {
			now.rows = now.rows.filter((x) => x.promptId !== m.promptId);
			schedule(now);
			return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
		}
		handOver(m.promptId);
		setRow(now, m.promptId, { state: r.state === 'unconfirmed' ? 'unconfirmed' : 'sent' });
		ls.link.send({ t: 'ack', reqId: m.reqId });
	}

	/** `session.queue`: an action on a row of the host's queue, or on a prompt sent from here that was not confirmed. */
	async function onQueue(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.queue' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		const agent = queueAgent(s.target);
		if (queue && agent && queue.has(agent, m.promptId)) {
			const r = await queue.act(agent, m.promptId, m.action);
			schedule(s);
			return r.ok ? ls.link.send({ t: 'ack', reqId: m.reqId }) : err(ls, m.reqId, r.code, r.error);
		}
		const row = s.rows.find((r) => r.promptId === m.promptId && (r.state === 'unconfirmed' || r.state === 'failed'));
		if (!row) return err(ls, m.reqId, 'stale', 'That prompt is no longer waiting.');
		if (m.action === 'retry') {
			// Whether it has arrived since: the row goes when the conversation shows it.
			landRows(s);
			schedule(s);
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		if (m.action === 'edit' || m.action === 'discard') {
			s.rows = s.rows.filter((r) => r.promptId !== m.promptId);
			schedule(s);
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		// Send now, Send anyway: again, knowing it may arrive twice.
		if (row.cut) return err(ls, m.reqId, 'unsupported', 'Too long to send again from here.');
		const r = await sendPrompt(s, row.text, m.promptId, working(s) ? 'steer' : 'now');
		if (r.state === 'refused') return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
		setRow(current(s), m.promptId, { state: r.state === 'unconfirmed' ? 'unconfirmed' : 'sent' });
		ls.link.send({ t: 'ack', reqId: m.reqId });
	}

	async function readMarkdown(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.readMarkdown' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		const linked = projected(s).some((turn) => turn.items.some((item) =>
			(item.t === 'text' || item.t === 'plan') && /\.md/i.test(item.md) &&
			markdownFileReferences(item.md).some((file) => file.path === m.reference),
		));
		if (!linked) return err(ls, m.reqId, 'unlinked-file', 'This file is no longer linked from the session.');
		const cwd = stateOf(s).facts.cwd || terminalOf(s)?.cwd || '';
		if (!posix.isAbsolute(m.reference) && !posix.isAbsolute(cwd)) return err(ls, m.reqId, 'file-unavailable', 'The session’s working directory is unavailable.');
		const path = posix.isAbsolute(m.reference) ? m.reference : posix.resolve(cwd, m.reference);
		const machine = s.target.via === 'transcript' ? s.target.machine : null;
		const name = posix.basename(path);
		let file;
		try {
			file = await d.request<{ text: string; last: number; lines: number }>('file.read', { path, offset: 1, ...(machine ? { on: machine } : {}) }, { timeoutMs: 12_000 });
		} catch (e) {
			const failure = e as { kind?: string; message?: string } | null;
			const kind = failure?.kind;
			if (kind === 'not_found') return err(ls, m.reqId, 'file-not-found', 'The file could not be found.');
			if (kind === 'invalid_params' && / is over \d+ MB$/.test(failure?.message ?? '')) return err(ls, m.reqId, 'file-too-large', 'The file is too large to preview.');
			return err(ls, m.reqId, 'file-unavailable', 'The file could not be read from the agent’s machine.');
		}
		if (typeof file?.text !== 'string') return err(ls, m.reqId, 'file-unavailable', 'The file could not be read.');
		const result = { t: 'session.markdown', reqId: m.reqId, name, text: file.text } as const;
		if (file.last < file.lines || utf8Length(JSON.stringify({ v: 1, ...result })) > MAX_MESSAGE_BYTES) {
			return err(ls, m.reqId, 'file-too-large', 'The file is too large to preview.');
		}
		if (ls.open.has(s.key) && sessions.get(s.key) === s) ls.link.send(result);
	}

	async function onAnswer(ls: LinkState, reqId: string, s: Sess, requestId: string, a: WaitingAnswer): Promise<void> {
		// A phone or watch's answer is always taken (04 §6); any other link's only with requireTap off.
		if (d.settings.get().requireTap && !TAP_KINDS.has(ls.link.device.kind)) return err(ls, reqId, 'tap-required', WHY.tapRequired);
		const r = await answer(s, requestId, a);
		if (r.code && r.outcome !== 'sent') {
			if (r.code === 'request-gone') return ls.link.send({ t: 'session.answered', reqId, ok: false, outcome: 'gone', error: r.error ?? 'Already answered' });
			return err(ls, reqId, r.code, r.error ?? '');
		}
		ls.link.send({ t: 'session.answered', reqId, ok: r.outcome === 'sent', outcome: r.outcome, ...(r.sent ? { sent: r.sent } : {}), ...(r.error ? { error: r.error } : {}) });
	}

	async function onSetting(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.setting' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		if (!(s.conv instanceof ThreadConversation)) return err(ls, m.reqId, 'unsupported', 'Not changeable from here yet');
		if (m.scope === 'default') return err(ls, m.reqId, 'unsupported', 'Only for this session for now.');
		const params: Record<string, unknown> =
			m.setting === 'model' ? { model: m.value } : m.setting === 'effort' ? { effort: m.value } : { ...(CODEX_MODES[m.value]?.settings ?? {}) };
		if (m.setting === 'mode' && !CODEX_MODES[m.value]) return err(ls, m.reqId, 'unsupported', `Ukjent modus ${m.value}.`);
		try {
			await s.conv.request('thread/settings/update', params);
			ls.link.send({ t: 'ack', reqId: m.reqId });
		} catch (e) {
			err(ls, m.reqId, 'unavailable', e instanceof Error ? e.message : String(e));
		}
	}

	async function onStart(ls: LinkState, m: Extract<FeatureMessage, { t: 'term.start' }>): Promise<void> {
		try {
			let addr = '';
			const labels = m.spaceId ? { 'herdr.space': m.spaceId } : undefined;
			// The phone names the host's own machine too: that is this machine, not another one.
			const machine = m.machine && m.machine !== d.hostId ? m.machine : undefined;
			const on = machine ? { on: machine } : {};
			const run = async (argv: string[]) => {
				const r = await d.request<Record<string, unknown>>('terminal.run', { argv, cwd: m.cwd, ...(m.name ? { name: m.name } : {}), ...(labels ? { labels } : {}), ...on });
				return typeof r?.address === 'string' ? r.address : '';
			};
			if (m.agent === 'codex') {
				if (machine) return err(ls, m.reqId, 'unavailable', WHY.remoteCodex);
				addr = (await d.managed.start({ cwd: m.cwd, ...(m.spaceId ? { spaceId: m.spaceId } : {}), ...(m.name ? { name: m.name } : {}) })).addr;
			} else if (m.agent === 'claude') addr = await run(['claude', ...(m.prompt ? [m.prompt] : [])]);
			else if (m.agent === 'codex-plain') addr = await run(['codex', ...(m.prompt ? [m.prompt] : [])]);
			else addr = await run(['sh', '-c', 'exec "${SHELL:-sh}" -l']);
			if (!addr) return err(ls, m.reqId, 'unavailable', 'hc answered without a terminal address.');
			ls.link.send({ t: 'term.started', reqId: m.reqId, addr, lineId: `hc:${addr}` });
		} catch (e) {
			err(ls, m.reqId, 'unavailable', e instanceof Error ? e.message : String(e));
		}
	}

	async function onStop(ls: LinkState, m: Extract<FeatureMessage, { t: 'term.stop' }>): Promise<void> {
		try {
			const t = d.herdr.terminal(m.addr);
			if (!t) return err(ls, m.reqId, 'unknown-terminal', `Could not find ${m.addr}.`);
			const tg = targetOf(t, bindings);
			if (m.how === 'interrupt') {
				const s = tg.via !== 'none' ? sessions.get(tg.key) : undefined;
				if (s?.conv instanceof ThreadConversation) await interrupt(s);
				else await d.request('terminal.interrupt', { terminal: m.addr });
			} else if (tg.via === 'thread' || tg.via === 'draft') await d.managed.terminate(tg.binding);
			else {
				await d.request('terminal.kill', { terminal: m.addr });
				await d.request('terminal.rm', { terminal: m.addr }).catch(() => {});
			}
			ls.link.send({ t: 'ack', reqId: m.reqId });
		} catch (e) {
			err(ls, m.reqId, 'unavailable', e instanceof Error ? e.message : String(e));
		}
	}

	/**
	 * A session borrowed for one use (term.decide, engine.*): opened when needed and held while in use;
	 * `giveBack` lets it linger and close like one the last link closed.
	 */
	function borrow(addr: string): Sess | null {
		const t = d.herdr.terminal(addr);
		if (!t) return null;
		const tg = targetOf(t, bindings);
		if (tg.via === 'none') return null;
		const s = ensure(tg.key, tg);
		s.linger?.();
		s.linger = null;
		return s;
	}

	function giveBack(s: Sess | null): void {
		if (s && sessions.get(s.key) === s && !s.links.size) release(s);
	}

	/** Waits (up to READY_MS) for a borrowed session's source to load, and a moment more for a replayed request. */
	async function ready(s: Sess): Promise<void> {
		if (!s.conv || s.conv.loaded) return;
		const end = d.clock.now() + READY_MS;
		while (!s.conv.loaded && d.clock.now() < end) await new Promise((r) => d.clock.after(100, () => r(undefined)));
		// Codex replays a waiting request right after thread/resume answers.
		await new Promise((r) => d.clock.after(200, () => r(undefined)));
	}

	async function engineAnswer(addr: string, requestId: string, a: WaitingAnswer | 'approve' | 'deny', origin: string, once: boolean): Promise<AnswerResult> {
		// Voice, CoS and the CLI answer only with requireTap off (04 §6).
		if (d.settings.get().requireTap) return { outcome: 'refused', code: 'tap-required', error: WHY.tapRequired };
		const s = borrow(addr);
		if (!s) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		try {
			await ready(s);
			let w: WaitingAnswer;
			if (a === 'approve' || a === 'deny') {
				const p = pendingOf(s)?.card;
				const decisions = p?.kind === 'codex-command' ? p.decisions : [];
				// Allow always is the default: the lasting approval when one is offered (§7, §11), unless "just this once".
				w = { t: 'codex', decision: a === 'deny' ? (denyDecision(decisions) ?? 'decline') : once ? 'accept' : lastingDecision(decisions) };
			} else w = a;
			log('info', `session: ${origin} answers ${requestId} on ${addr}`);
			return await answer(s, requestId, w);
		} finally {
			giveBack(s);
		}
	}

	async function enginePending(addr: string): Promise<PendingRequest | null> {
		const s = borrow(addr);
		if (!s) return null;
		try {
			await ready(s);
			return pendingOf(s)?.card ?? null;
		} finally {
			giveBack(s);
		}
	}

	async function engineAnswerLine(addr: string): Promise<string | null> {
		const s = borrow(addr);
		if (!s) return null;
		try {
			await ready(s);
			return answerLineOf(projected(s).at(-1));
		} finally {
			giveBack(s);
		}
	}

	async function engineWaiting(addr?: string): Promise<Array<{ addr: string; name?: string; request: PendingRequest }>> {
		const terms = addr ? [d.herdr.terminal(addr)].filter((t): t is HerdrTerminal => !!t) : d.herdr.terminals();
		const out: Array<{ addr: string; name?: string; request: PendingRequest }> = [];
		for (const t of terms) {
			if (t.state !== 'live' || (!addr && t.labels['gjetr.codex.role'] === 'server' && bindings.get(t.labels['gjetr.codex'] ?? '')?.tui)) continue;
			const tg = targetOf(t, bindings);
			if (tg.via !== 'thread' && tg.via !== 'transcript') continue;
			// Without an addr: the ones hc says are blocked, and the ones whose open session has a card.
			const known = sessions.get(tg.key);
			if (!addr && t.status?.state !== 'blocked' && !(known && pendingOf(known))) continue;
			const request = await enginePending(t.address);
			if (request) out.push({ addr: t.address, ...(t.name ? { name: t.name } : {}), request });
		}
		return out;
	}

	function settingsMessage(): HostBody {
		const { requireTap, parkAfterSec } = d.settings.get();
		return { t: 'host.settings', requireTap, parkAfterSec };
	}

	function broadcastSettings(): void {
		for (const ls of links) if (ls.link.features.has('session')) ls.link.send(settingsMessage());
		// Answerable.voice follows the setting.
		for (const s of sessions.values()) schedule(s);
		touch();
	}

	// What the queue file holds goes on from here, with no device connected.
	queue?.restore();

	return {
		extras(t): TermExtras {
			const tg = targetOf(t, bindings);
			if (tg.via === 'none') return tg.why ? { sessionWhy: tg.why } : {};
			const s = sessions.get(tg.key);
			const p = s ? pendingOf(s) : null;
			const agent = tg.via === 'transcript' ? 'claude-code' : 'codex';
			if (!p || (tg.via === 'transcript' && t.status?.state !== 'blocked')) return { session: agent };
			return { session: agent, request: { id: p.card.id, kind: p.card.kind, summary: summaryOf(p.card), decidable: p.card.kind === 'codex-command' && p.card.state === 'open' && decidable(p.card.decisions) } };
		},
		hidden(t) {
			if (t.labels['gjetr.codex.role'] !== 'server') return false;
			const b = bindings.get(t.labels['gjetr.codex'] ?? '');
			return !!b?.tui;
		},
		bind(fn) {
			touch = fn;
		},
		join(link) {
			const ls: LinkState = { link, open: new Set(), ...(link.v3 ? { subs3: new Map<string, number>() } : {}) };
			links.add(ls);
			if (link.features.has('session')) link.send(settingsMessage());
			const by = link.device.name;
			const run = (p: Promise<void>) => void p.catch((e: unknown) => log('warn', `session: ${String(e)}`));
			return {
				message(m) {
					switch (m.t) {
						case 'session.open':
							return openSession(ls, m.reqId, m.addr, m.turns);
						case 'session.close':
							return closeSession(ls, m.sessionKey);
						case 'session.earlier':
							return run(earlier(ls, m));
						case 'session.prompt':
							return run(onPrompt(ls, m, by));
						case 'session.queue':
							return run(onQueue(ls, m));
						case 'session.answer': {
							const s = sessionFor(ls, m.reqId, m.sessionKey);
							if (s && !readOnly(ls, m.reqId, s)) run(onAnswer(ls, m.reqId, s, m.requestId, m.answer));
							return;
						}
						case 'session.interrupt': {
							const s = sessionFor(ls, m.reqId, m.sessionKey);
							if (s && !readOnly(ls, m.reqId, s)) run(interrupt(s).then(() => ls.link.send({ t: 'ack', reqId: m.reqId }), (e: unknown) => err(ls, m.reqId, 'unavailable', String(e))));
							return;
						}
						case 'session.setting':
							return run(onSetting(ls, m));
						case 'session.readMarkdown':
							return run(readMarkdown(ls, m));
						case 'session.complete':
						case 'session.item':
							return err(ls, m.reqId, 'unsupported', 'Not supported yet');
						case 'term.decide': {
							const s = borrow(m.addr);
							if (!s) return err(ls, m.reqId, 'request-gone', 'Already answered');
							// The notification's buttons: one tap is one decision, never the lasting one; deny is
							// decline, or cancel where Codex offers only that.
							const card = pendingOf(s)?.card;
							const decisions = card?.kind === 'codex-command' ? card.decisions : [];
							const decision = m.decision === 'approve' ? 'accept' : (denyDecision(decisions) ?? 'decline');
							return run(onAnswer(ls, m.reqId, s, m.requestId, { t: 'codex', decision }).finally(() => giveBack(s)));
						}
						case 'term.pending':
							// The CLI's `gjetr-live pending` (CoS reads what it would approve).
							return run(engineWaiting(m.addr).then((waiting) => ls.link.send({ t: 'term.waiting', reqId: m.reqId, waiting })));
						case 'term.answer':
							// The CLI's `gjetr-live answer`: the engine's way, with its gate, claim and lasting option.
							return run(engineAnswer(m.addr, m.requestId, m.answer, `${link.device.kind} ${link.device.name}`, m.once === true).then((r) => {
								if (r.outcome === 'sent') return ls.link.send({ t: 'session.answered', reqId: m.reqId, ok: true, outcome: 'sent', ...(r.sent ? { sent: r.sent } : {}) });
								if (r.code === 'request-gone' || r.outcome === 'gone') return ls.link.send({ t: 'session.answered', reqId: m.reqId, ok: false, outcome: 'gone', error: r.error ?? 'Already answered' });
								return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
							}));
						case 'host.setting':
							if (!TAP_KINDS.has(link.device.kind)) return err(ls, m.reqId, 'tap-required', 'This setting is changed from the app.');
							if (m.requireTap === undefined && m.parkAfterSec === undefined) return err(ls, m.reqId, 'bad-setting', 'No setting given.');
							d.settings.set({ ...(m.requireTap !== undefined ? { requireTap: m.requireTap } : {}), ...(m.parkAfterSec !== undefined ? { parkAfterSec: m.parkAfterSec } : {}) });
							broadcastSettings();
							return ls.link.send({ t: 'ack', reqId: m.reqId });
						case 'term.start':
							return run(onStart(ls, m));
						case 'term.stop':
							return run(onStop(ls, m));
						case 'claude.hook':
							if (!d.hook) return err(ls, m.reqId, 'unavailable', 'The hook cannot be installed from here.');
							return run(d.hook(m.machine ?? null, m.action).then((r) => ls.link.send({ t: 'claude.hook.state', reqId: m.reqId, ...r } as HostBody)));
						case 'ui.focus':
							d.focus?.(link.device, m);
							return;
					}
				},
				sub(sub, addr, epoch, rev) {
					if (!ls.subs3) return;
					openSession(ls, { sub, ...(epoch !== undefined ? { epoch } : {}), ...(rev !== undefined ? { rev } : {}) }, addr);
				},
				unsub(sub) {
					const key = [...(ls.subs3 ?? [])].find(([, n]) => n === sub)?.[0];
					if (key !== undefined) closeSession(ls, key);
				},
				close() {
					links.delete(ls);
					for (const key of [...ls.open]) closeSession(ls, key);
				},
			};
		},
		close() {
			unwatch();
			transcripts.close();
			unwatchCos?.();
			queue?.close();
			for (const s of [...sessions.values()]) drop(s);
			links.clear();
		},
		blocked(addr) {
			const t = d.herdr.terminal(addr);
			if (t?.status?.state === 'blocked') return true;
			const s = t ? sessions.get((targetOf(t, bindings) as { key?: string }).key ?? '') : undefined;
			return !!(s && pendingOf(s));
		},
		engine: {
			pending: enginePending,
			answerLine: engineAnswerLine,
			waiting: engineWaiting,
			read(addr) {
				const s = borrow(addr);
				try {
					return s ? (projected(s).at(-1) ?? null) : null;
				} finally {
					giveBack(s);
				}
			},
			async prompt(addr, text, origin) {
				const s = borrow(addr);
				if (!s) return { state: 'refused', code: 'no-session', error: 'No session view for this terminal.' };
				try {
					const promptId = `${origin}-${d.clock.now().toString(36)}-${++promptSeq}`;
					addRow(s, promptId, text, origin === 'voice' ? 'talt' : 'CoS');
					const r = await sendPrompt(s, text, promptId, working(s) ? 'steer' : 'now');
					const now = current(s);
					if (r.state === 'refused') {
						now.rows = now.rows.filter((x) => x.promptId !== promptId);
						schedule(now);
					} else setRow(now, promptId, { state: r.state === 'unconfirmed' ? 'unconfirmed' : 'sent' });
					return r;
				} finally {
					giveBack(current(s));
				}
			},
			answer(addr, requestId, a, origin, opts) {
				return engineAnswer(addr, requestId, a, origin, opts?.once === true);
			},
		},
	};
}

/** A turn's answer in one line, for a notification: the last final text (or the last text), its words without Markdown. */
export function answerLineOf(t: Turn | undefined): string | null {
	const texts = (t?.items ?? []).filter((i): i is Extract<Item, { t: 'text' }> => i.t === 'text');
	const answer = [...texts].reverse().find((x) => x.phase === 'final') ?? texts.at(-1);
	if (!answer) return null;
	const words = answer.md
		.split('\n')
		.map((l) => l.replace(/^\s*(#{1,6}\s+|[-*+]\s+|>\s*|\d+[.)]\s+)/, '').trim())
		.filter((l) => l && !/^(```|---|\|)/.test(l))
		.join('\n')
		.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[*_`~]+/g, '');
	const line = firstLine(words, 400).trim();
	return line || null;
}
