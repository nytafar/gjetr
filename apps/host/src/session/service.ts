// SessionService (design 05, 5.5): the module behind session.*, one per host. It finds the source
// of each agent terminal (a Claude transcript through its session label, a managed Codex thread
// through its binding), holds one conversation per session key for every link that has it open,
// sends protocol 3 snapshots and coalesced patches with one rev per session (Track3), keeps the prompt rows, and
// answers requests under the approval rule. The workspace reads Term.session/sessionWhy/request
// from it.
import { posix } from 'node:path';
import type { FeatureLink, FeatureMessage } from '@gjetr/engine';
import { isAgentTerminal, machineOf, parseTerminal, type HerdrChange, type HerdrState, type HerdrTerminal } from '@gjetr/herdr';
import type { Clock, HostBody } from '@gjetr/protocol';
import { MAX_MESSAGE_BYTES } from '@gjetr/protocol';
import {
	emptyBase, firstLine, markdownFileReferences, project, utf8Length, WIRE_LIMITS,
	type CodexDecision, type ConversationState, type Item, type PendingRequest, type PromptRow, type SessionInfo, type Turn, type WaitingAnswer,
} from '@gjetr/conversation';
import type { SessionFeature } from '../herdr/front.ts';
import type { TermExtras } from '../herdr/workspaceFeed.ts';
import { promptHash, RESTARTED, SendLedger, UNRECORDED, type LedgerEntry } from './ledger.ts';
import { EMPTY_MARK, timeMark } from './since.ts';
import { FirstUnconfirmed, NOT_CONFIRMED, readBindings, untilListening, type ManagedBinding, type ManagedCodex } from './managed.ts';
import { PromptHeldBack, PromptUnconfirmed } from '@gjetr/plugin/queue';
import { HostQueues, type AgentStatus } from './queue.ts';
import { createTranscriptSources } from './sources.ts';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import { Track3, type View3 } from './track3.ts';
import { MAX_SESSION_SUBS, type AgentPage, type AgentReceipt, type AgentScreen, type SubEndCode, type Turn3 } from '@gjetr/protocol/v3';
import type { OpenTiming } from './transcript.ts';
import { agentArgv, LABEL_ORIGIN, LABEL_START, LABEL_START_WHAT, folderNamed, isFolderName, lookAtFolder, startWhat, type StartOptions, type Permissions, type StartRequest, type Trust } from './start.ts';
import { decidable, denyDecision, lastingDecision, sessionInfo, summaryOf } from './view.ts';
import { nothingStarted } from './hcErrors.ts';
import { ClaudeAgent, CodexAgent, type AgentConversation, type AnswerResult, type Receipt } from './agent.ts';
import type { AppServer, CosThreadSource } from '@gjetr/codex';

export const CLAUDE_LABEL = 'obsidian-herdr.session';
export const PATCH_EVERY_MS = 150;
export const LINGER_MS = 30_000;
export const LINGER_BLOCKED_MS = 5 * 60_000;
export const ROW_LAND_MS = 20_000;
/** How long engine.* waits for a cold session's source to load. */
export const READY_MS = 8_000;
/** The same words to the same session within this long are one prompt, unless a turn ended between (agent.send). */
export const REPEAT_MS = 10 * 60_000;
/** And for this long whatever has ended: a client that repeats a call does so within it, and a short turn is over by then. */
export const REPEAT_LEAST_MS = 60_000;
/** The longest `agent.send` waits before it answers with what it knows; the send goes on. */
export const SEND_ANSWER_MS = 20_000;
/** How long a terminal just started is watched for ending at once, before the start is answered. */
export const START_LOOK_MS = 1500;
/** How long `agent.read` tells of a prompt the conversation does not show. */
const MESSAGE_SHOWN_MS = 60 * 60_000;
/** The most text of a screen that is sent: the newest. */
const SCREEN_CHARS = 200_000;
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
	/** The live provider per kind of line, and the ones offered for each; absent where the host offers no choice. */
	live?: LiveChoices;
	liveOptions?: Record<LiveKind, readonly string[]>;
}

export type LiveKind = 'cos' | 'codex' | 'claude';
export type LiveChoices = Record<LiveKind, string>;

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
	/** Logs one line per cold `session.open` of a transcript: how long its tail and the whole file took (GJETR_DEBUG). */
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
	 * `session.prompt{when: queue}` is refused, and what was sent is remembered only until it stops.
	 */
	queueDir?: string;
	/**
	 * Reads Claude transcripts on the host's own disk (the plugin's LocalTranscriptSource). Left out, the
	 * host's machine is read through hc `file.read` like any other.
	 */
	localTranscripts?: TranscriptSource;
	/** How an agent started for this origin (`term.start`) asks for permission: the host's own setting. Left out: as it does itself. */
	permissions?: (origin: string | undefined) => Permissions | undefined;
	/** How long a queued prompt handed over waits for its turn to start before the next may go (the plugin's default when left out). */
	queueTurnGraceMs?: number;
}

export interface SessionAccounts {
	of(t: HerdrTerminal | undefined, cos: boolean): string | undefined;
	bind(touch: () => void): void;
}

export type { Receipt } from './agent.ts';

interface Sess {
	key: string;
	target: Exclude<Target, { via: 'none' }>;
	conv: AgentConversation | null;
	/** What the workspace last showed of it: its Term.request and when its last turn ended. */
	sentPending: string;
	rows: PromptRow[];
	rowTimers: Map<string, () => void>;
	links: Set<LinkState>;
	timer: (() => void) | null;
	linger: (() => void) | null;
	removed: Set<string>;
	/**
	 * The session this one became (a draft's thread, a rotation), once dropped: a call that awaited across
	 * the move (a first prompt starts the thread it moves to) finishes its rows there.
	 */
	movedTo?: Sess;
	/** Its protocol 3 subscribers' epoch, rev and diff base (design 11). */
	track3: Track3;
	/** Who waits for its source to load or fail (onLoaded), called from its change or its drop. */
	loadWaiters: Set<() => void>;
}

interface LinkState {
	link: FeatureLink;
	open: Set<string>;
	/** Its subscriptions by session key (design 11, 4.2). */
	subs: Map<string, number>;
}

/** The subscription an open was asked for by, and what its page holds. */
type Who = { sub: number; epoch?: string; rev?: number };

/** v1's error codes for an open that failed, as a subscription's end. */
const SUB_END: Record<string, SubEndCode> = { 'unknown-terminal': 'unknown-terminal', 'no-session': 'no-session', 'too-many-sessions': 'too-many' };

/**
 * Links whose tap counts as the user's own for `requireTap` (04 §6): paired phones and
 * watches. Links on the host-local token (the CLI) count as `cli` here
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
		/** The last answer in the terminal's session as Markdown (its final text), for reading aloud (design 12). */
		answerText(addr: string): Promise<string | null>;
	};
	/** For tests and the CoS hc guard: is this terminal waiting on an answer now? */
	blocked(addr: string): boolean;
} {
	const log = d.log ?? (() => {});
	const transcripts = createTranscriptSources({ request: d.request, herdr: d.herdr, clock: d.clock, ...(d.localTranscripts ? { local: d.localTranscripts } : {}) });
	const sessions = new Map<string, Sess>();
	const links = new Set<LinkState>();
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

	const agentOf = (s: Sess): 'claude-code' | 'codex' => s.conv?.agent ?? (s.target.via === 'transcript' ? 'claude-code' : 'codex');
	const stateOf = (s: Sess): ConversationState => s.conv?.state ?? emptyBase();
	const terminalOf = (s: Sess) => d.herdr.terminal(s.target.addr);
	/** SessionInfo, with the account the session runs on when the host knows it (design 10). */
	const infoOf = (s: Sess): SessionInfo => {
		const info = sessionInfo(agentOf(s), stateOf(s), terminalOf(s), s.conv?.models, s.target.via === 'cos');
		const account = d.accounts?.of(s.target.via === 'cos' ? undefined : terminalOf(s), s.target.via === 'cos');
		return account ? { ...info, account } : info;
	};
	// A session's account appeared or changed: its info goes out with the next patch.
	d.accounts?.bind(() => {
		for (const s of sessions.values()) if (s.links.size) schedule(s);
	});
	const working = (s: Sess): boolean => s.conv?.working ?? terminalOf(s)?.status?.state === 'working';
	/** The id a prompt goes to the agent with (clientUserMessageId): this host's, so a row knows its prompt. */
	const clientIdOf = (promptId: string): string => `gjetr:${d.hostId}:${promptId}`;

	// ---------- the prompt queue (ADR-0010; ./queue.ts) ----------

	/** Every prompt sent, by promptId (./ledger.ts). */
	const ledger = new SendLedger({ clock: d.clock, log, ...(d.queueDir !== undefined ? { dir: d.queueDir } : {}) });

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
		keep(ensure(tg.key, tg));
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
			const s = keep(ensure(tg.key, tg));
			try {
				await ready(s);
				// A held row starts a turn of its own; Send now joins the running one, or starts one at rest.
				const when = options.held ? 'now' : working(s) ? 'steer' : 'now';
				const { receipt: r, now } = await deliver(s, { promptId: row.promptId, text: row.text, by: row.by ?? 'queue' }, when);
				if (r.state === 'sent') return;
				// Not sent, or not known to be: the queue keeps the row and says which.
				if (r.state === 'unconfirmed') {
					removeRow(now, row.promptId);
					throw new PromptUnconfirmed('The agent has not confirmed it got this prompt.', row.promptId);
				}
				if (options.held && (r.code === 'busy' || r.code === 'blocked')) throw new PromptHeldBack(r.error ?? 'The agent is not ready.');
				throw new Error(r.error ?? 'Not sent.');
			} finally {
				giveBack(current(s));
			}
		},
		delivered(agent, row) {
			const tg = targetOfAgent(agent);
			const s = tg ? sessions.get(tg.key) : undefined;
			return s ? landed(s, row.promptId) : false;
		},
		changed(agent) {
			for (const s of sessions.values()) if (queueAgent(s.target) === agent) schedule(s);
			// Term.heldMessages.
			touch();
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
			key, target: tg, conv: null, sentPending: '[null,null]',
			rows: [], rowTimers: new Map(), links: new Set(), timer: null, linger: null, removed: new Set(), track3: new Track3(),
			loadWaiters: new Set(),
		};
		sessions.set(key, s);
		const sess = s;
		const changed = (c: { type: string }) => {
			// Who waits for the source hears of it once the conversation has said all it says now.
			if (sess.loadWaiters.size && sess.conv && (sess.conv.loaded || sess.conv.problem)) queueMicrotask(() => settled(sess));
			if (c.type === 'replaced') {
				// Rows that landed in what was read go before the snapshot shows them twice.
				landRows(sess);
				// Every link gets the whole session again, at the next rev.
				sess.track3.dirty();
				for (const ls of sess.links) whole(ls, sess);
				afterChange(sess);
				return;
			}
			schedule(sess);
		};
		if (tg.via === 'transcript') {
			const { machine, path } = tg;
			s.conv = new ClaudeAgent({
				source: transcripts.for(machine), empty: () => transcripts.empty(machine, path), trouble: transcripts.trouble(machine, path), path, clock: d.clock, changed,
				terminal: () => terminalOf(sess), addr: () => sess.target.addr, request: d.request,
				// One line per cold open, for the trace of how long a session takes to show.
				...(d.trace ? { opened: (t: OpenTiming) => log('info', `session.open ${key} on ${machine ?? 'this machine'}: tail ${t.tailMs} ms, ${t.settleMs === null ? 'whole in the tail' : `settle ${t.settleMs} ms`}, ${t.bytes} bytes, ${t.turns} turns (${t.held} held)`) } : {}),
			});
		} else if (tg.via === 'thread') {
			s.conv = new CodexAgent({ sock: tg.binding.sock, threadId: tg.binding.thread!, gen: tg.binding.gen, clock: d.clock, connect: d.connectCodex, changed, log, bindingId: tg.binding.bindingId });
		} else if (tg.via === 'cos' && d.cos) {
			const cos = d.cos;
			const connect = async () => {
				const as = cos.appServer();
				if (!as || as.ended) throw new Error(WHY.cosDown);
				return as;
			};
			s.conv = new CodexAgent({ sock: '', threadId: tg.threadId, gen: 0, clock: d.clock, connect, changed, log });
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

	/** Calls `fn` once `s`'s source has loaded or failed, or it is dropped, or after `ms` at the latest. */
	function onLoaded(s: Sess, ms: number, fn: () => void): void {
		let cancel = (): void => {};
		const fire = (): void => {
			if (!s.loadWaiters.delete(fire)) return;
			cancel();
			fn();
		};
		s.loadWaiters.add(fire);
		cancel = d.clock.after(ms, fire);
	}

	function settled(s: Sess): void {
		for (const w of [...s.loadWaiters]) w();
	}

	/** The session `s` is now: itself, or the one it moved to while a call awaited. */
	function current(s: Sess): Sess {
		let c = s;
		while (sessions.get(c.key) !== c && c.movedTo) c = c.movedTo;
		return c;
	}

	/** Held: a linger that would let it go is called off. */
	function keep(s: Sess): Sess {
		s.linger?.();
		s.linger = null;
		return s;
	}

	/** A rotation: the link follows the agent from `from` to its next session, which it gets whole (`replaces` names the old). */
	function follow(ls: LinkState, from: Sess, to: Sess): void {
		ls.open.delete(from.key);
		from.links.delete(ls);
		to.links.add(ls);
		ls.open.add(to.key);
		moveSub(ls, from.key, to.key);
		whole(ls, to, from.key);
	}

	/** The session is gone for this link: it leaves, and its subscription ends with why. */
	function leave(ls: LinkState, s: Sess, reason: 'no-session' | 'exited' | 'switched'): void {
		ls.open.delete(s.key);
		s.links.delete(ls);
		closed(ls, s.key, reason);
	}

	function drop(s: Sess): void {
		settled(s);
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
		const waitingCallId = s.conv?.waitingCallId;
		const work = s.conv ? s.conv.runningHint : t?.status ? t.status.state === 'working' || t.status.state === 'blocked' : undefined;
		return project(st, 'all', { limits: WIRE_LIMITS, ...(work !== undefined ? { working: work } : {}), ...(waitingCallId ? { waitingCallId } : {}) });
	}

	/** The card a session shows for what its agent waits on now. */
	function pendingOf(s: Sess): PendingRequest | null {
		return s.conv?.card(!d.settings.get().requireTap) ?? null;
	}

	function rowsOf(s: Sess): PromptRow[] {
		const inAgent: PromptRow[] = (s.conv?.inAgent ?? []).map((q, i) => ({ promptId: `in-agent:${i}:${q.at}`, text: q.text.slice(0, WIRE_LIMITS.text), state: 'in-agent' as const, at: q.at || new Date(d.clock.now()).toISOString() }));
		// The host's queue: one per agent, the same rows in every session of it and on every link.
		const agent = queue ? queueAgent(s.target) : null;
		const queued = agent ? queue!.rows(agent).filter((q) => !s.rows.some((r) => r.promptId === q.promptId)) : [];
		return [...s.rows, ...queued, ...inAgent];
	}

	function earlierOf(s: Sess, firstIndex: number): number | 'unknown' {
		const st = stateOf(s);
		// Opened on its tail, or a thread with older pages: the turns before are counted once read.
		if (s.conv?.earlierUnknown) return 'unknown';
		return st.earlierIds.length + firstIndex;
	}

	function problemOf(s: Sess): string | null {
		if (s.target.via === 'draft') return null;
		return s.conv?.problem ?? null;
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
		if (!s.links.size) s.track3.dirty();
		else {
			const p = s.track3.patch(view3(s));
			if (p) for (const ls of s.links) ls.link.v3!.sub(ls.subs.get(s.key)!, 'sub.patch', s.track3.epoch, s.track3.rev, p);
		}
		// The workspace's request and the row timers care too.
		afterChange(s);
	}

	/** After a change: the workspace's Term.request and Term.lastTurnEndedAt. */
	function afterChange(s: Sess): void {
		pokeQueue(s);
		const json = JSON.stringify([pendingOf(s), s.conv?.turnEndedAt]);
		if (json !== s.sentPending) {
			s.sentPending = json;
			touch();
		}
	}

	// ---------- prompt rows (4.4) ----------

	/** The agent a session's prompts are remembered under; CoS's own thread has no queue, but its prompts go through it too. */
	const ledgerAgent = (s: Sess): string => queueAgent(s.target) ?? s.key;

	/** Whether a prompt is in the conversation; once seen there, it stays so. */
	function landed(s: Sess, promptId: string): boolean {
		const e = ledger.get(promptId);
		if (!e || e.landed !== undefined) return !!e;
		const conv = s.conv;
		if (!conv) return false;
		const same = ledger.of(e.agent).filter((x) => x.hash === e.hash && (x.state === 'sending' || x.state === 'sent' || x.state === 'unconfirmed')).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
		const settled = same.flatMap((x) => (x.landed === undefined ? [] : [x.landed]));
		const open = same.filter((x) => x.landed === undefined);
		/** A prompt in the conversation for as many of these as there are, each its own: the oldest takes the first. */
		const seats = (these: LedgerEntry[]): Map<LedgerEntry, string> => {
			const taken = new Set(settled);
			const out = new Map<LedgerEntry, string>();
			for (const x of these) {
				const key = conv.landed(clientIdOf(x.promptId), x, x.mark, taken);
				if (key === null) continue;
				taken.add(key);
				out.set(x, key);
			}
			return out;
		};
		// The same words sent twice are two prompts, and one of them seen may be either's: only one that what is
		// seen cannot do without has landed. What is known stays known.
		const all = seats(open).size;
		const sure = all ? open.filter((x) => seats(open.filter((y) => y !== x)).size < all) : [];
		for (const [x, key] of seats(sure)) ledger.put({ ...x, landed: key });
		return ledger.get(promptId)?.landed !== undefined;
	}

	/** Whether a promptId given again is a prompt the host has: the agent has it (or may), or its queue does. */
	function had(e: LedgerEntry): boolean {
		if (e.state === 'refused' || e.state === 'repeat') return false;
		return e.state !== 'queued' || !!queue?.has(e.agent, e.promptId);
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
		const keep = s.rows.filter((r) => (r.state !== 'sent' && r.state !== 'unconfirmed') || !landed(s, r.promptId));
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
		const clientId = clientIdOf(promptId);
		if (s.target.via === 'draft') {
			// A managed Codex with no thread yet: its first prompt starts one.
			if (when === 'steer') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
			const b = s.target.binding;
			const space = b.scope.startsWith('space:') ? b.scope.slice(6) : undefined;
			try {
				await d.managed.first(b, text, clientId, space);
				return { state: 'sent' };
			} catch (e) {
				return { state: e instanceof FirstUnconfirmed ? 'unconfirmed' : 'refused', error: e instanceof Error ? e.message : String(e) };
			}
		}
		if (!s.conv) return { state: 'refused', code: 'unavailable', error: 'No session view for this terminal.' };
		return s.conv.prompt(text, clientId, when);
	}

	/**
	 * Delivers a prompt a row shows (4.4): sends it, and settles the row in the session the agent is in by then
	 * (a draft's first prompt moves it to its thread). Refused: a row added here goes, one already there (a
	 * resend) stays as it was. Otherwise the row is sent or unconfirmed. The ledger has the prompt on disk before
	 * it goes, so a client that lost the ack and repeats it is acked without a second send, also after a restart.
	 */
	async function deliver(s: Sess, p: { promptId: string; text: string; by?: string }, when: 'now' | 'steer'): Promise<{ receipt: Receipt; now: Sess }> {
		if (p.by !== undefined) addRow(s, p.promptId, p.text, p.by);
		const before = ledger.get(p.promptId);
		// Sent once already, knowing it may arrive twice: either one there is this prompt.
		const again = before?.state === 'sent' || before?.state === 'unconfirmed';
		const mark = again ? before.mark : s.target.via === 'draft' ? EMPTY_MARK : (s.conv?.mark() ?? timeMark(d.clock.now()));
		const entry = ledger.take({ promptId: p.promptId, agent: ledgerAgent(s), addr: s.target.addr, text: p.text, state: 'sending', ...(mark ? { mark } : {}), ...(before?.once ? { once: true } : {}) });
		const receipt: Receipt = entry.once && !ledger.saved ? { state: 'refused', code: 'unavailable', error: UNRECORDED } : await sendPrompt(s, p.text, p.promptId, when);
		const now = current(s);
		const { state, started, code, error } = receipt;
		// Not sent now: what was known of it before still holds (a row the queue goes on holding, a first send).
		if (state === 'refused' && (again || before?.state === 'queued')) ledger.put(before);
		else ledger.put({ ...(ledger.get(p.promptId) ?? entry), state, ...(started !== undefined ? { started } : {}), ...(code ? { code } : {}), ...(error ? { error } : {}) });
		if (receipt.state === 'refused') {
			if (p.by !== undefined) removeRow(now, p.promptId);
			return { receipt, now };
		}
		setRow(now, p.promptId, { state: receipt.state });
		return { receipt, now };
	}

	function removeRow(s: Sess, promptId: string): void {
		s.rows = s.rows.filter((x) => x.promptId !== promptId);
		s.rowTimers.get(promptId)?.();
		s.rowTimers.delete(promptId);
		schedule(s);
	}

	async function interrupt(s: Sess): Promise<void> {
		if (s.conv) return s.conv.interrupt();
		await d.request('terminal.interrupt', { terminal: s.target.addr });
	}

	/** One answer to the request shown now. `requestId` must still be it; the first claim wins (U120). */
	function answer(s: Sess, requestId: string, a: WaitingAnswer): AnswerResult {
		if (!s.conv) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		const r = s.conv.answer(requestId, a, !d.settings.get().requireTap);
		if (r.outcome === 'sent') {
			schedule(s);
			touch();
		}
		return r;
	}

	/** What `approve` or `deny` means for the card shown now: deny is decline, or cancel where only that is offered. */
	function verdict(s: Sess, v: 'approve' | 'deny', lasting: boolean): WaitingAnswer {
		const card = pendingOf(s);
		const decisions = card?.kind === 'codex-command' ? card.decisions : [];
		if (v === 'deny') return { t: 'codex', decision: denyDecision(decisions) ?? 'decline' };
		return { t: 'codex', decision: lasting ? lastingDecision(decisions) : 'accept' };
	}

	// ---------- herdr changes: rotation, exits, pokes ----------

	// A new CoS thread (the old one could not be resumed): its links move over, as on a rotation.
	const unwatchCos = d.cos?.onThread(() => {
		const now = cosTarget();
		for (const s of [...sessions.values()]) {
			if (s.target.via !== 'cos' || (now.via === 'cos' && now.key === s.key)) continue;
			const next = now.via === 'cos' && s.links.size ? keep(ensure(now.key, now)) : null;
			for (const ls of [...s.links]) {
				if (next) follow(ls, s, next);
				else leave(ls, s, 'switched');
			}
			drop(s);
		}
	});

	/** Each terminal's state when last heard of, and when a turn was seen to end there, by hc's clock for it. */
	const wasIn = new Map<string, { state: string | undefined; ms: number | null }>();
	const turnEnds = new Map<string, number>();
	/** hc's own word for an end (`done`, since when) is kept too: the next turn takes it off the terminal. */
	const keepDone = (t: HerdrTerminal | undefined): void => {
		if (t?.status?.state === 'done' && t.statusMs !== null) turnEnds.set(t.address, t.statusMs);
	};
	for (const t of d.herdr.terminals()) {
		wasIn.set(t.address, { state: t.status?.state, ms: t.statusMs });
		keepDone(t);
	}
	/** Between two events nothing is missed; after a reset turns may have come and gone unseen. */
	function seeTurnEnds(c: HerdrChange): void {
		for (const a of c.removed) {
			wasIn.delete(a);
			turnEnds.delete(a);
		}
		for (const a of c.terms) {
			const t = d.herdr.terminal(a);
			const now = t?.status?.state;
			const before = wasIn.get(a);
			const was = before?.state;
			wasIn.set(a, { state: now, ms: t?.statusMs ?? null });
			if (c.reset && before?.ms !== t?.statusMs) turnEnds.delete(a);
			if (!c.reset && (was === 'working' || was === 'blocked') && (now === 'idle' || now === 'done') && t!.statusMs !== null) turnEnds.set(a, t!.statusMs);
			keepDone(t);
		}
	}

	/** When the terminal's last turn ended, only where it is known: seen here, told by hc (`done`), or by the conversation. */
	function lastTurnEnd(t: HerdrTerminal, s: Sess | undefined): string | undefined {
		const said = s?.conv?.turnEndedAt;
		const known = [turnEnds.get(t.address), t.status?.state === 'done' ? t.statusMs : null, said ? Date.parse(said) : null].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
		return known.length ? new Date(Math.max(...known)).toISOString() : undefined;
	}

	const unwatch = d.herdr.watch((c) => {
		seeTurnEnds(c);
		// After a reset one that is gone may only be on a machine that does not answer.
		if (!c.reset) for (const a of c.removed) endedTerms.add(a);
		bindings = readBindings(d.herdr.terminals());
		const touched = new Set(c.reset ? [...sessions.values()].map((s) => s.target.addr) : [...c.terms, ...c.removed]);
		for (const s of [...sessions.values()]) {
			if (s.target.via === 'cos') continue; // not a terminal: rotates through cos.onThread
			const addrs = new Set([s.target.addr, ...(s.target.via !== 'transcript' ? [s.target.binding.server, s.target.binding.tui ?? ''] : [])]);
			if (![...addrs].some((a) => touched.has(a)) && !c.reset) continue;
			const now = s.target.via === 'transcript' ? target(s.target.addr) : rebind(s);
			if (now.via !== 'none' && now.key === s.key) {
				s.target = now;
				s.conv?.look();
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
				keep(next);
				const moved = s.rows.filter((r) => !next.rows.some((x) => x.promptId === r.promptId));
				next.rows = [...next.rows, ...moved];
				// A row already sent keeps its time to land.
				for (const r of moved) if (r.state === 'sent' || r.state === 'unconfirmed') setRow(next, r.promptId, { state: r.state });
				s.movedTo = next;
			}
			const reason = now.via === 'none' ? (d.herdr.terminal(s.target.addr)?.state === 'live' ? 'no-session' : 'exited') : 'switched';
			for (const ls of [...s.links]) {
				if (next) follow(ls, s, next);
				else leave(ls, s, reason);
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
				s.conv?.look();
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
		ls.link.v3!.end(who.sub, SUB_END[code] ?? 'host', message.slice(0, 400));
	}

	// ---------- protocol 3 (design 11, section 4.2) ----------

	/** The plugin's turns of `s` as protocol 3 carries them, numbered as v1's are. */
	function projected3(s: Sess): Turn3[] {
		return s.conv ? s.conv.turns3(stateOf(s).earlierIds.length) : [];
	}

	function view3(s: Sess): View3 {
		return {
			key: s.key,
			addr: s.target.addr,
			agent: agentOf(s),
			info: infoOf(s),
			turns: projected3(s),
			earlier: (i) => earlierOf(s, i),
			pending: pendingOf(s),
			rows: rowsOf(s),
			problem: problemOf(s),
		};
	}

	/** The whole session to one link: a `sub.snap` at the session's rev. */
	function whole(ls: LinkState, s: Sess, replaces?: string): void {
		const sub = ls.subs.get(s.key);
		if (sub === undefined) return;
		const body = s.track3.snapshot(view3(s), SNAPSHOT_TURNS, SNAPSHOT_BYTES, replaces);
		ls.link.v3!.sub(sub, 'sub.snap', s.track3.epoch, s.track3.rev, body);
	}

	/** The session is gone for this link: its subscription ends. */
	function closed(ls: LinkState, key: string, reason: 'no-session' | 'exited' | 'switched'): void {
		const sub = ls.subs.get(key);
		ls.subs.delete(key);
		if (sub !== undefined) ls.link.v3!.end(sub, reason);
	}

	/** A rotation: the link's subscription follows the agent to its next session. */
	function moveSub(ls: LinkState, from: string, to: string): void {
		const sub = ls.subs.get(from);
		if (sub === undefined) return;
		ls.subs.delete(from);
		ls.subs.set(to, sub);
	}

	/** The turns a page read brought in front of `oldest` count as sent, and so does the count before them. */
	function sentInFront3(s: Sess, oldest: string | undefined): void {
		const all = projected3(s);
		s.track3.sentAlready(all.slice(0, Math.max(0, all.findIndex((x) => x.id === oldest))));
		s.track3.earlierAlready(earlierOf(s, 0));
	}

	function sessionFor(ls: LinkState, reqId: string, key: string): Sess | null {
		const s = sessions.get(key);
		if (!s || !ls.open.has(key)) {
			err(ls, reqId, 'stale', `Session ${key} is not open.`);
			return null;
		}
		return s;
	}

	function openSession(ls: LinkState, reqId: Who, addr: string): void {
		const isCos = (!!d.cos || !!d.cosSession) && addr === (d.cos?.lineId ?? 'cos');
		const t = isCos ? undefined : d.herdr.terminal(addr);
		if (!isCos && (!t || t.state !== 'live')) return failOpen(ls, reqId, 'unknown-terminal', `Could not find ${addr}.`);
		const tg = isCos ? cosTarget() : targetOf(t!, bindings);
		if (tg.via === 'none') return failOpen(ls, reqId, 'no-session', tg.why ?? 'No session view for this terminal.');
		if (!ls.open.has(tg.key) && ls.open.size >= MAX_SESSION_SUBS) return failOpen(ls, reqId, 'too-many-sessions', `At most ${MAX_SESSION_SUBS} open sessions per link.`);
		// One subscription per session and link: another for the same session takes its place.
		const had = ls.subs.get(tg.key);
		if (had !== undefined && had !== reqId.sub) ls.link.v3!.end(had, 'switched');
		ls.subs.set(tg.key, reqId.sub);
		const s = keep(ensure(tg.key, tg));
		if (s.conv && !s.conv.loaded && !s.links.has(ls)) {
			// A cold session still reading its source (a long transcript takes seconds): the snapshot waits for
			// it, up to READY_MS, so the view opens on its turns rather than on "no turns yet" until a patch
			// brings them. The link joins only then, so no patch reaches it before its snapshot.
			ls.open.add(s.key);
			s.conv.look();
			const join = (): void => {
				if (!ls.open.has(s.key)) return; // closed meanwhile
				// Released by its last other viewer meanwhile: open it again.
				if (sessions.get(s.key) !== s) return openSession(ls, reqId, addr);
				joinSession(ls, reqId, s);
			};
			if (s.conv.problem) join();
			else onLoaded(s, READY_MS, join);
			return;
		}
		joinSession(ls, reqId, s);
	}

	function joinSession(ls: LinkState, reqId: Who, s: Sess): void {
		if (s.timer) {
			// The others get what is pending first, so the joiner starts at the same rev.
			s.timer();
			s.timer = null;
			flush(s);
		}
		s.links.add(ls);
		ls.open.add(s.key);
		s.conv?.look();
		// A resumed subscription that holds this epoch and rev has it all: nothing goes.
		if (!s.track3.holds(reqId.epoch, reqId.rev)) whole(ls, s);
	}

	function closeSession(ls: LinkState, key: string): void {
		ls.open.delete(key);
		ls.subs.delete(key);
		const s = sessions.get(key);
		if (!s) return;
		s.links.delete(ls);
		if (!s.links.size) release(s);
	}

	async function earlier(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.earlier' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		if (!ls.link.v3) return err(ls, m.reqId, 'unsupported', 'Earlier turns are paged over protocol 3.');
		const page = await pageBefore(s, m.before, m.turns, () => ls.open.has(s.key));
		if (page === 'gone') return;
		if (page === 'no-conversation') return err(ls, m.reqId, 'stale', `Session ${s.key} is not open.`);
		// `before` names no turn any more: the page has the snapshot that read gave by now; the answer is no turns.
		ls.link.v3!.rep(m.reqId, { sessionKey: s.key, turns: page.turns, earlier: page.earlier });
	}

	/**
	 * The `want` turns before the turn `before`, read in when they are not held. `found` is false when no turn has
	 * that id: the turn a tail began in the middle of, which the whole read gave its own id. The count is then the
	 * newest snapshot's. 'gone': the session was let go, or `alive` said nobody waits any more.
	 */
	async function pageBefore(s: Sess, before: string, want: number, alive: () => boolean): Promise<{ found: boolean; turns: Turn3[]; from: number; earlier: number | 'unknown' } | 'gone' | 'no-conversation'> {
		const conv = s.conv;
		if (!conv) return 'no-conversation';
		// A transcript opened on its tail is being read whole: `before` is found among the ids that read gives.
		if (conv.earlierUnknown) {
			await conv.settled();
			if (sessions.get(s.key) !== s || !alive()) return 'gone';
		}
		let all = projected3(s);
		let i = all.findIndex((t) => t.id === before);
		// The page reaches past the turns held (a page of the transcript: 100 turns, or 16 MiB, which a few long
		// turns fill; a page of a thread): one more is read, and another while that brought too few, a handful at the most.
		for (let n = 0; n < MORE_PAGES && i >= 0 && i < want && conv.hasEarlier; n++) {
			const held = all.length;
			const oldest = all[0]?.id;
			await conv.earlier(want).catch(() => {});
			if (sessions.get(s.key) !== s) return 'gone';
			// The turns it brought in front are paged to, never patched. A turn the read brought at the end (the
			// file grew meanwhile) is a change like any other.
			sentInFront3(s, oldest);
			schedule(s);
			if (!alive()) return 'gone';
			all = projected3(s);
			i = all.findIndex((t) => t.id === before);
			if (all.length <= held) break;
		}
		if (i < 0) {
			const from = Track3.from(all, SNAPSHOT_TURNS, SNAPSHOT_BYTES);
			return { found: false, turns: [], from, earlier: earlierOf(s, from) };
		}
		const from = Math.max(0, i - Math.min(50, want));
		return { found: true, turns: all.slice(from, i), from, earlier: earlierOf(s, from) };
	}

	async function onPrompt(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.prompt' }>, by: string): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		const known = ledger.get(m.promptId);
		if (known && had(known)) {
			if (!samePrompt(known, ledgerAgent(s), m.text)) return err(ls, m.reqId, 'prompt-id-used', ID_USED);
			// The same prompt again: the agent has it, or is getting it now, or its queue holds it.
			if (known.error === RESTARTED && !landed(s, m.promptId) && !rowsOf(s).some((r) => r.promptId === m.promptId)) {
				addRow(s, m.promptId, m.text, by);
				setRow(s, m.promptId, { state: 'unconfirmed' });
			}
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		if (m.when === 'queue') {
			const agent = queueAgent(s.target);
			if (!queue || !agent) return err(ls, m.reqId, 'unsupported', 'This session has no queue.');
			// Held on the host: it goes when the agent is at rest, at once if it is now. The same id again is the same row.
			hold(s, agent, m.promptId, m.text, by);
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		const { receipt: r } = await deliver(s, { promptId: m.promptId, text: m.text, by }, m.when);
		if (r.state === 'refused') return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
		ls.link.send({ t: 'ack', reqId: m.reqId });
	}

	const ID_USED = 'This promptId was used for another prompt or another session.';
	const samePrompt = (e: LedgerEntry, agent: string, text: string): boolean => e.agent === agent && e.hash === promptHash(text);

	const settleQueue = (): void => ledger.settleQueued((e) => !!queue?.has(e.agent, e.promptId));

	/** Puts a prompt in the host's queue. The ledger has it first: at rest, the queue sends it before `add` returns. */
	function hold(s: Sess, agent: string, promptId: string, text: string, by: string, once = false): void {
		ledger.take({ promptId, agent, addr: s.target.addr, text, state: 'queued', ...(once ? { once } : {}) });
		// Held, it would go at a time nobody could tell a repeat of it from.
		if (once && !ledger.saved) return ledger.put({ ...ledger.get(promptId)!, state: 'refused', code: 'unavailable', error: UNRECORDED });
		queue!.add(agent, promptId, text, by);
		schedule(s);
	}

	// ---------- by address, for a client that follows no session ----------

	/** `agent.send`s under way, by promptId. */
	const sending = new Map<string, Promise<void>>();

	/** The newest earlier prompt `e` repeats, but for the `done` ones: the same words to the same agent, lately or still in its queue. */
	function twin(e: LedgerEntry, done: ReadonlySet<string>): LedgerEntry | undefined {
		const all = ledger.of(e.agent);
		const older = all.slice(0, all.findIndex((x) => x.promptId === e.promptId));
		return older.reverse().find((x) => !done.has(x.promptId) && x.hash === e.hash && had(x) && (d.clock.now() - Date.parse(x.at) < REPEAT_MS || !!queue?.has(x.agent, x.promptId)));
	}

	/** Sends the prompt `e` was taken on for, or finds that it was sent already. The ledger says how it went. */
	async function sendTaken(s: Sess, e: LedgerEntry, m: Extract<FeatureMessage, { t: 'agent.send' }>, by: string): Promise<void> {
		const refuse = (code: string, error: string): void => ledger.put({ ...ledger.get(e.promptId)!, state: 'refused', code, error });
		// Each earlier one is looked at in turn: one still being sent is waited for, and may turn out refused.
		const done = new Set<string>();
		for (let t = m.allowRepeat ? undefined : twin(e, done); t; t = twin(e, done)) {
			await sending.get(t.promptId);
			if (!had(ledger.get(t.promptId) ?? t)) continue;
			await ready(s);
			// Only the end of the turn it landed in says that the same words now are meant anew. While it is not
			// known to have landed, another turn's end says nothing of it.
			landed(current(s), t.promptId);
			const then = ledger.get(t.promptId) ?? t;
			if (d.clock.now() - Date.parse(then.at) >= REPEAT_LEAST_MS && then.landed !== undefined && current(s).conv?.endedWith(then.landed, then.mark)) {
				done.add(then.promptId);
				continue;
			}
			return ledger.put({ ...ledger.get(e.promptId)!, state: 'repeat', repeatOf: then.promptId });
		}
		await ready(s);
		const now = current(s);
		if (sessions.get(now.key) !== now) return refuse('exited', 'The session ended before it was sent.');
		if (m.when !== 'queue') return void (await deliver(now, { promptId: m.promptId, text: m.text, by }, m.when));
		if (!queue) return refuse('unsupported', 'This host has no queue.');
		const status = queueStatus(e.agent);
		// At rest with nothing before it, it goes straight away, and the receipt is the send's own.
		if ((status === 'idle' || status === 'done') && !queue.rows(e.agent).some((r) => r.state === 'queued' || r.state === 'sending')) {
			const { receipt } = await deliver(now, { promptId: m.promptId, text: m.text, by }, 'now');
			if (receipt.state !== 'refused' || (receipt.code !== 'busy' && receipt.code !== 'blocked')) return;
		}
		hold(current(now), e.agent, m.promptId, m.text, by, true);
	}

	/** Terminals known to have ended that hc's state no longer holds. hc gives no address twice. */
	const endedTerms = new Set<string>();
	const hasEnded = (addr: string): boolean => {
		const t = d.herdr.terminal(addr);
		return t ? t.state !== 'live' : endedTerms.has(addr);
	};

	/** What is known of a prompt now. `s`: its agent's session, when it is held. */
	function receiptOf(e: LedgerEntry, s: Sess | null): AgentReceipt {
		if (e.state === 'repeat') {
			const first = ledger.get(e.repeatOf!);
			return first ? { ...receiptOf(first, s), promptId: e.promptId, repeatOf: first.promptId } : { promptId: e.promptId, addr: e.addr, at: e.at, state: 'unknown', reason: 'It repeated an earlier prompt that is no longer remembered.', repeatOf: e.repeatOf! };
		}
		const say = (state: AgentReceipt['state'], reason?: string, code?: string): AgentReceipt => ({
			promptId: e.promptId, addr: targetOfAgent(e.agent)?.addr ?? e.addr, state, at: e.at, ...(e.started !== undefined ? { started: e.started } : {}),
			...(code ? { code } : {}), ...(reason ? { reason: reason.slice(0, 400) } : {}),
		});
		if (s ? landed(s, e.promptId) : e.landed !== undefined) return say('landed');
		const row = queue?.has(e.agent, e.promptId) ? queue.rows(e.agent).find((r) => r.promptId === e.promptId) : undefined;
		if (row?.state === 'queued' || row?.state === 'sending') return say('queued');
		if (row?.state === 'failed' && e.state === 'queued') return say('not-sent', `${row.error ?? 'It could not be sent.'} The host still holds it for the user to send or discard.`, 'unavailable');
		switch (e.state) {
			case 'claimed':
			case 'sending':
				return say('unknown', 'It is still being handed over.');
			case 'sent':
				return hasEnded(targetOfAgent(e.agent)?.addr ?? e.addr) ? say('unknown', 'Its agent ended before the conversation showed it.') : say('handed-over');
			case 'unconfirmed':
				return say('unknown', e.error ?? 'The agent has not confirmed it got it.');
			case 'queued':
				return say('not-sent', 'It was taken out of the queue.', 'removed');
			case 'refused':
				return say('not-sent', e.error ?? 'Not sent.', e.code ?? 'unavailable');
		}
	}

	/** The session of an agent the ledger names, borrowed (`giveBack`), or null when it has none now. */
	function borrowAgent(agent: string): Sess | null {
		const tg = targetOfAgent(agent);
		return tg ? keep(ensure(tg.key, tg)) : null;
	}

	async function onAgentRead(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.read' }>): Promise<void> {
		const found = reach(m.addr);
		if ('code' in found) return err(ls, m.reqId, found.code, found.reason);
		const held = keep(ensure(found.tg.key, found.tg));
		try {
			await ready(held);
			let s = current(held);
			// A managed Codex nothing was said to has no conversation to wait for: it is read as an empty one.
			if (s.conv && !s.conv.loaded) return err(ls, m.reqId, 'not-ready', s.conv.problem ?? 'The session is still being read. Ask again.');
			let turns = projected3(s);
			let from = turns.length;
			if (m.before !== undefined) {
				const page = await pageBefore(s, m.before, m.turns, () => true);
				if (page === 'gone') return err(ls, m.reqId, 'not-ready', 'The session changed while it was read. Ask again.');
				if (page === 'no-conversation' || !page.found) return err(ls, m.reqId, 'stale', `The session has no turn ${m.before} now.`);
				({ turns, from } = page);
			}
			s = current(s);
			const cut = Track3.from(turns, m.turns, SNAPSHOT_BYTES);
			const problem = problemOf(s);
			ls.link.v3!.rep(m.reqId, {
				sessionKey: s.key, addr: s.target.addr, agent: agentOf(s), info: infoOf(s),
				turns: turns.slice(cut), earlier: earlierOf(s, m.before === undefined ? cut : from + cut),
				pending: pendingOf(s), messages: messagesOf(s), ...(problem ? { problem: problem.slice(0, 400) } : {}),
			} satisfies AgentPage);
		} finally {
			giveBack(current(held));
		}
	}

	/** The prompts on their way to a session, oldest first: what the ledger knows, and the rows it does not. */
	function messagesOf(s: Sess): AgentPage['messages'] {
		const out: AgentPage['messages'] = [];
		const known = new Set<string>();
		for (const e of ledger.of(ledgerAgent(s))) {
			known.add(e.promptId);
			if (e.state === 'refused' || e.state === 'repeat' || (e.state === 'queued' && !had(e))) continue;
			const r = receiptOf(e, s);
			// One the conversation never showed (a slash command it does not write down) is not waited for all day.
			if (r.state === 'landed' || (r.state !== 'queued' && r.state !== 'not-sent' && d.clock.now() - Date.parse(e.at) > MESSAGE_SHOWN_MS)) continue;
			out.push({ ...r, text: e.text.slice(0, 400) });
		}
		for (const r of rowsOf(s)) {
			if (known.has(r.promptId)) continue;
			const state = r.state === 'queued' || r.state === 'sending' ? 'queued' : r.state === 'failed' ? 'not-sent' : r.state === 'unconfirmed' ? 'unknown' : 'handed-over';
			out.push({ promptId: r.promptId, addr: s.target.addr, state, at: r.at, text: r.text.slice(0, 400), ...(r.error ? { reason: r.error.slice(0, 400) } : {}) });
		}
		return out;
	}

	async function onAgentScreen(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.screen' }>): Promise<void> {
		const t = d.herdr.terminal(m.addr);
		if (!t || !allow(t)) return err(ls, m.reqId, 'unknown-terminal', `Could not find ${m.addr}.`);
		// A managed Codex shows itself in its TUI, not in its server's terminal.
		const tg = targetOf(t, bindings);
		const addr = tg.via === 'none' ? t.address : tg.addr;
		if (tg.via === 'none' && !isAgentTerminal(t)) return err(ls, m.reqId, 'not-agent', `${m.addr} runs no agent.`);
		try {
			const r = await d.request<{ text?: unknown; complete?: unknown }>('terminal.read', { terminal: addr, lines: m.lines ?? 0 });
			const text = typeof r?.text === 'string' ? r.text : '';
			const partial = r?.complete === false || text.length > SCREEN_CHARS;
			ls.link.v3!.rep(m.reqId, { addr, text: text.slice(-SCREEN_CHARS), at: new Date(d.clock.now()).toISOString(), ...(partial ? { partial: true } : {}) } satisfies AgentScreen);
		} catch (e) {
			err(ls, m.reqId, (e as { kind?: unknown } | null)?.kind === 'not_found' ? 'unknown-terminal' : 'unavailable', e instanceof Error ? e.message : String(e));
		}
	}

	/** The session a terminal's address reaches, or why there is none. */
	function reach(addr: string): { tg: Exclude<Target, { via: 'none' }>; agent: string } | { code: string; reason: string } {
		const t = d.herdr.terminal(addr);
		if (!t) return { code: 'unknown-terminal', reason: `Could not find ${addr}.` };
		if (t.state !== 'live') return { code: 'exited', reason: `${addr} has ended.` };
		const tg = targetOf(t, bindings);
		const agent = queueAgent(tg);
		if (tg.via === 'none' || !agent) return { code: 'no-session', reason: tg.via === 'none' && tg.why ? tg.why : 'No session view for this terminal.' };
		return { tg, agent };
	}

	async function onAgentSend(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.send' }>, by: string): Promise<void> {
		const reply = (r: AgentReceipt): void => {
			log('info', `session: ${ls.link.device.kind} ${by} sends ${m.promptId} to ${m.addr} (${m.text.length} characters, "${firstLine(m.text, 80)}"): ${r.state}${r.code ? ` (${r.code})` : ''}${r.repeatOf ? `, repeat of ${r.repeatOf}` : ''}`);
			ls.link.v3!.rep(m.reqId, r);
		};
		const found = reach(m.addr);
		if ('code' in found) return reply({ promptId: m.promptId, addr: m.addr, at: new Date(d.clock.now()).toISOString(), state: 'not-sent', ...found });
		const { tg, agent } = found;
		const known = ledger.get(m.promptId);
		if (known && !samePrompt(known, agent, m.text)) return err(ls, m.reqId, 'prompt-id-used', ID_USED);
		const s = keep(ensure(tg.key, tg));
		try {
			if (!known || (!had(known) && (known.state !== 'repeat' || m.allowRepeat))) {
				// Taken on, and on disk, before anything is waited for: another like it that comes now finds it.
				const e = ledger.take({ promptId: m.promptId, agent, addr: m.addr, text: m.text, state: 'claimed', once: true });
				const run = sendTaken(s, e, m, by).catch((x: unknown) => {
					const now = ledger.get(m.promptId)!;
					ledger.put({ ...now, state: now.state === 'claimed' ? 'refused' : 'unconfirmed', error: x instanceof Error ? x.message : String(x) });
				}).finally(() => {
					sending.delete(m.promptId);
					giveBack(current(s));
				});
				sending.set(m.promptId, run);
			}
			const run = sending.get(m.promptId);
			if (run) await within(run, SEND_ANSWER_MS);
			reply(receiptOf(ledger.get(m.promptId)!, current(s)));
		} finally {
			if (!sending.has(m.promptId)) giveBack(current(s));
		}
	}

	/** Waits for `p`, for at most `ms`. */
	function within(p: Promise<void>, ms: number): Promise<void> {
		return new Promise((resolve) => {
			const cancel = d.clock.after(ms, resolve);
			void p.finally(() => {
				cancel();
				resolve();
			});
		});
	}

	async function onAgentReceipt(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.receipt' }>): Promise<void> {
		const e = ledger.get(m.promptId);
		const begun = e ? undefined : ledger.start(m.promptId);
		if (begun && !begun.addr) return err(ls, m.reqId, 'start-unknown', 'It went with a start that may have happened. The same start asked for again finds it.');
		if (!e) return err(ls, m.reqId, 'unknown-prompt', 'No prompt with this id is remembered.');
		// Its conversation is read for it, unless what happened is known without.
		const s = borrowAgent(e.agent);
		try {
			const open = (x: LedgerEntry | undefined): boolean => !!x && x.landed === undefined && (x.state === 'sending' || x.state === 'sent' || x.state === 'unconfirmed');
			if (s && open(e.repeatOf ? ledger.get(e.repeatOf) : e)) await ready(s);
			ls.link.v3!.rep(m.reqId, receiptOf(ledger.get(m.promptId) ?? e, s && current(s)));
		} finally {
			giveBack(s && current(s));
		}
	}

	/** `session.queue`: an action on a row of the host's queue, or on a prompt sent from here that was not confirmed. */
	async function onQueue(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.queue' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		const agent = queueAgent(s.target);
		if (queue && agent && queue.has(agent, m.promptId)) {
			const r = await queue.act(agent, m.promptId, m.action);
			settleQueue();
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
		const { receipt: r } = await deliver(s, { promptId: m.promptId, text: row.text }, working(s) ? 'steer' : 'now');
		if (r.state === 'refused') return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
		ls.link.send({ t: 'ack', reqId: m.reqId });
	}

	/**
	 * An image of the session (ADR-0018), for the URL the shell serves the page: only one the session's
	 * turns name, read from its transcript, so a request can reach no other part of the file.
	 */
	async function readImage(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.readImage' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		if (!s.conv?.readImage) return err(ls, m.reqId, 'unsupported', 'This session’s images cannot be read.');
		const bytes = await s.conv.readImage(m.record, m.index);
		if (bytes === 'unnamed') return err(ls, m.reqId, 'image-not-found', 'The session has no such image.');
		if (!bytes) return err(ls, m.reqId, 'image-not-found', 'The image could not be read from the transcript.');
		const mediaType = bytes.mediaType || sniffedImageType(bytes.data);
		if (!mediaType) return err(ls, m.reqId, 'image-not-found', 'The image is of no known type.');
		if (ls.open.has(s.key) && sessions.get(s.key) === s) ls.link.send({ t: 'session.image', reqId: m.reqId, mediaType, data: bytes.data });
	}

	async function readMarkdown(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.readMarkdown' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		// Its words and its plans (Claude's ExitPlanMode), as the page shows them.
		const md = (e: Turn3['entries'][number]): string | null =>
			e.kind === 'text' ? e.text : e.kind === 'tool' && e.name.toLowerCase() === 'exitplanmode' && typeof e.input.plan === 'string' ? e.input.plan : null;
		const linked = projected3(s).some((turn) => turn.entries.some((e) => {
			const text = md(e);
			return text !== null && /\.md/i.test(text) && markdownFileReferences(text).some((file) => file.path === m.reference);
		}));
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
		const r = answer(s, requestId, a);
		if (r.code && r.outcome !== 'sent') {
			if (r.code === 'request-gone') return ls.link.send({ t: 'session.answered', reqId, ok: false, outcome: 'gone', error: r.error ?? 'Already answered' });
			return err(ls, reqId, r.code, r.error ?? '');
		}
		ls.link.send({ t: 'session.answered', reqId, ok: r.outcome === 'sent', outcome: r.outcome, ...(r.sent ? { sent: r.sent } : {}), ...(r.error ? { error: r.error } : {}) });
	}

	async function onSetting(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.setting' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		if (!s.conv) return err(ls, m.reqId, 'unsupported', 'Not changeable from here yet');
		const r = await s.conv.setting(m.setting, m.value, m.scope);
		if (r.ok) ls.link.send({ t: 'ack', reqId: m.reqId });
		else err(ls, m.reqId, r.code, r.error);
	}

	// ---------- term.start (./start.ts) ----------

	/** Starts under way, by startId. */
	const starting = new Map<string, { what: string; done: Promise<unknown> }>();

	async function onStart(ls: LinkState, m: StartRequest, by: string): Promise<void> {
		const { startId } = m;
		if (startId === undefined) return start(ls, m, by, false);
		const what = startWhat(m);
		const other = (): void => err(ls, m.reqId, 'prompt-id-used', 'This startId was used for another start or prompt.');
		const now = starting.get(startId);
		if (now && now.what !== what) return other();
		const sent = ledger.get(startId);
		if (sent && (m.prompt === undefined || sent.hash !== promptHash(m.prompt))) return other();
		// Taken on before anything is waited for: the same start asked for now waits its turn, and finds the terminal.
		const done = (now?.done ?? Promise.resolve()).then(() => start(ls, m, by, true));
		const mine = { what, done: done.catch(() => {}) };
		starting.set(startId, mine);
		try {
			await done;
		} finally {
			if (starting.get(startId) === mine) starting.delete(startId);
		}
	}

	/**
	 * The terminal a startId started, asked of hc: its labels outlive the host. Finished ones count, but for a
	 * Codex server that got no thread and is not `noted` in the ledger (its start was taken back). None is not
	 * "never started": hc leaves out a machine that is slow to answer.
	 */
	async function startedBefore(startId: string, machine: string | null, noted: boolean): Promise<HerdrTerminal | undefined> {
		const r = await d.request<{ terminals?: unknown[] } | null>('terminal.list', { all: true, labels: { [LABEL_START]: startId } });
		const all = (Array.isArray(r?.terminals) ? r.terminals : []).map(parseTerminal).filter((t): t is HerdrTerminal => t?.labels[LABEL_START] === startId && machineOf(t.address) === machine);
		return all.find((t) => t.state === 'live') ?? all.find((t) => noted || !t.labels['gjetr.codex'] || t.labels['gjetr.codex.thread']);
	}

	/** The folders the host knows on a machine: where its terminals are, and on this one Herdr's spaces. */
	function foldersOn(machine: string | null): string[] {
		return [...d.herdr.terminals().filter((t) => machineOf(t.address) === machine).map((t) => t.cwd), ...(machine === null ? d.herdr.spaces().map((x) => x.folder) : [])];
	}

	async function start(ls: LinkState, m: StartRequest, by: string, mayRepeat: boolean): Promise<void> {
		const who = `${ls.link.device.kind} ${by}`;
		const wanted = `${m.agent} in ${m.cwd}${m.machine ? ` on ${m.machine}` : ''}${m.origin ? ` (${m.origin})` : ''}${m.prompt ? `, ${m.prompt.length} characters, "${firstLine(m.prompt, 80)}"` : ''}`;
		const fail = (code: string, message: string, folders?: string[]): void => {
			log('info', `session: ${who} starts ${wanted}: ${code === 'start-unknown' ? 'may have started' : `not started (${code})`}: ${message}`);
			if (folders && ls.link.v3) ls.link.v3.rep(m.reqId, { message, folders }, code);
			else err(ls, m.reqId, code, message);
		};
		const promptId = m.startId ?? `start-${d.clock.now().toString(36)}-${++promptSeq}`;
		const prompt = m.agent === 'shell' ? undefined : m.prompt;
		const permissions = m.agent === 'shell' ? undefined : d.permissions?.(m.origin);
		const options: StartOptions = { ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}), ...(permissions ? { permissions } : {}) };
		// The phone names the host's own machine too: that is this machine, not another one.
		const machine = m.machine && m.machine !== d.hostId ? m.machine : undefined;
		const on = machine ? { on: machine } : {};
		if (m.agent === 'shell' && (m.model || m.effort)) return fail('unsupported', 'A shell takes no model or effort.');
		if (m.agent === 'codex' && machine) return fail('unavailable', WHY.remoteCodex);
		const maybe = (why: string): void => fail('start-unknown', `${why.replace(/\.$/, '')}. It may have started; nothing more was done. The same startId finds it once hc lists it, and never starts another.`);
		const noted = mayRepeat ? ledger.start(m.startId!) : undefined;
		if (noted && noted.what !== startWhat(m)) return fail('prompt-id-used', 'This startId was used for another start.');
		/** hc was asked to run it, and then: it gave a terminal. */
		let asked = false;
		let started = false;
		const running = (): void => {
			if (m.startId) {
				ledger.putStart(m.startId, startWhat(m));
				if (!ledger.saved) {
					ledger.dropStart(m.startId);
					throw new Error('This host cannot write down what it starts, so nothing was started: a repeat could not be told from the first.');
				}
			}
			asked = true;
		};
		try {
			let addr = '';
			let state: 'running' | 'ended' | 'unknown' = 'running';
			let binding: ManagedBinding | null = null;
			let trust: Trust | undefined;
			let before: HerdrTerminal | undefined;
			try {
				if (mayRepeat) before = await startedBefore(m.startId!, machine ?? null, !!noted);
			} catch (e) {
				if (!noted) throw e;
				if (!noted.addr) return maybe(e instanceof Error ? e.message : String(e));
			}
			const again = !!before || !!noted?.addr;
			if (!again && noted) return maybe('An earlier try was not answered, and hc does not list its terminal');
			if (again) {
				if (before && before.labels[LABEL_START_WHAT] !== startWhat(m)) return fail('prompt-id-used', 'This startId was used for another start.');
				addr = before?.address ?? noted!.addr!;
				before ??= d.herdr.terminal(addr);
				state = before?.state === 'live' ? 'running' : before || hasEnded(addr) ? 'ended' : 'unknown';
				if (state === 'ended') endedTerms.add(addr);
				if (before) binding = readBindings([before]).get(before.labels['gjetr.codex'] ?? '') ?? null;
			} else {
				// Looked up before anything is started. A machine that does not say (null) is left to say no to the start itself.
				// A client without a startId is from before names were looked up: its folder is a path, as it was.
				const named = m.startId !== undefined && isFolderName(m.cwd) ? folderNamed(m.cwd, foldersOn(machine ?? null)) : { folder: m.cwd };
				if ('code' in named) {
					return fail(named.code, named.code === 'no-folder' ? `No folder called ${m.cwd} is known on ${machine ?? d.hostId}. Nothing was started; give its path.` : `${named.folders.length} folders are called ${m.cwd} on ${machine ?? d.hostId}. Nothing was started; give the path of one.`, named.folders);
				}
				const folder = await lookAtFolder(d.request, named.folder, m.agent, on);
				if (folder?.cwd === null) return fail('no-folder', `There is no folder ${named.folder} on ${machine ?? d.hostId}. Nothing was started.`);
				const cwd = folder?.cwd ?? named.folder;
				if (m.agent === 'claude') trust = folder?.trust ?? 'unknown';
				const labels = {
					...(m.origin ? { [LABEL_ORIGIN]: m.origin } : {}),
					...(m.startId ? { [LABEL_START]: m.startId, [LABEL_START_WHAT]: startWhat(m) } : {}),
				};
				if (m.agent === 'codex') {
					({ addr, binding } = await d.managed.start({ cwd, ...(m.spaceId ? { spaceId: m.spaceId } : {}), ...(m.name ? { name: m.name } : {}), labels, options, running }));
				} else {
					const argv = m.agent === 'shell' ? ['sh', '-c', 'exec "${SHELL:-sh}" -l'] : agentArgv(m.agent, options, prompt);
					const all = { ...(m.spaceId ? { 'herdr.space': m.spaceId } : {}), ...labels };
					running();
					const r = await d.request<Record<string, unknown>>('terminal.run', { argv, cwd, ...(m.name ? { name: m.name } : {}), ...(Object.keys(all).length ? { labels: all } : {}), ...on });
					addr = typeof r?.address === 'string' ? r.address : '';
				}
			}
			if (!addr) throw new Error('hc answered without a terminal address');
			started = true;
			if (m.startId) ledger.putStart(m.startId, startWhat(m), addr);
			// An agent that ends at once (a flag it does not know, no login) is told of, not taken for one at work.
			if (m.startId && !again && !(binding && prompt !== undefined) && (await endsAtOnce(addr))) state = 'ended';
			let message: AgentReceipt | undefined;
			if (prompt !== undefined && binding) {
				const first = await firstMessage(binding, promptId, prompt, by);
				if (first.reason === NOT_CONFIRMED) {
					// Its server is taken away again, and the thread never had a turn.
					if (m.startId) ledger.dropStart(m.startId);
					return fail('unavailable', NOT_CONFIRMED);
				}
				message = first;
				addr = first.addr;
			} else if (prompt !== undefined && m.agent === 'claude') {
				// It went with the program's own words: everything the session says comes after.
				const e = ledger.get(promptId) ?? ledger.take({ promptId, agent: addr, addr, text: prompt, state: 'sent', mark: EMPTY_MARK });
				message = receiptOf(e, null);
			} else if (prompt !== undefined && m.agent === 'codex') {
				// Its server is not there to ask.
				const e = ledger.get(promptId);
				message = e ? receiptOf(e, null) : { promptId, addr, state: 'unknown', at: new Date(d.clock.now()).toISOString(), reason: 'It is not known whether it was sent.' };
			}
			if (hasEnded(addr)) state = 'ended';
			log('info', `session: ${who} starts ${wanted}: ${again ? 'already ' : ''}${addr}${state === 'running' ? '' : ` (${state})`}${trust && trust !== 'trusted' ? `, folder ${trust}` : ''}${permissions && !again ? (permissions === 'skip' ? ', without permission prompts' : ', permissions auto') : ''}${message ? `, message ${promptId} ${message.state}` : ''}`);
			ls.link.send({ t: 'term.started', reqId: m.reqId, addr, lineId: `hc:${addr}`, ...(again ? { again: true as const } : {}), ...(m.startId ? { state } : {}), ...(trust ? { trust } : {}), ...(message ? { message } : {}) });
		} catch (e) {
			const why = e instanceof Error ? e.message : String(e);
			if (m.startId && asked) {
				if (started || !nothingStarted(e)) return maybe(why);
				ledger.dropStart(m.startId);
			}
			fail('unavailable', why);
		}
	}

	/** Looks at a terminal just started: whether it ends within START_LOOK_MS. Its agent reporting is answer enough. */
	async function endsAtOnce(addr: string): Promise<boolean> {
		const over = (): boolean => d.herdr.terminal(addr)?.state === 'finished';
		if (over() || d.herdr.terminal(addr)?.status) return over();
		await new Promise<void>((resolve) => {
			const done = (): void => {
				cancel();
				off();
				resolve();
			};
			const cancel = d.clock.after(START_LOOK_MS, done);
			const off = d.herdr.watch(() => {
				if (over() || d.herdr.terminal(addr)?.status) done();
			});
		});
		return over();
	}

	/** The first message to a managed Codex just started, once its server listens. Asked for again, it is not sent again. */
	async function firstMessage(b: ManagedBinding, promptId: string, text: string, by: string): Promise<AgentReceipt> {
		const live = targetOfAgent(`codex:${b.bindingId}`);
		const tg = live ?? { via: 'draft' as const, key: `codex:${b.bindingId}:new`, addr: b.server, binding: b };
		const agent = `codex:${b.bindingId}`;
		const s = keep(ensure(tg.key, tg));
		try {
			const known = ledger.get(promptId);
			if ((!known || !had(known)) && tg.via === 'draft') {
				const e = ledger.take({ promptId, agent, addr: b.server, text, state: 'claimed', once: true });
				const run = (async () => {
					await untilListening(d.connectCodex, b.sock, d.clock);
					await deliver(current(s), { promptId, text, by }, 'now');
				})().catch((x: unknown) => {
					const now = ledger.get(promptId) ?? e;
					ledger.put({ ...now, state: now.state === 'claimed' ? 'refused' : 'unconfirmed', error: x instanceof Error ? x.message : String(x) });
				}).finally(() => {
					sending.delete(promptId);
					giveBack(current(s));
				});
				sending.set(promptId, run);
			}
			const run = sending.get(promptId);
			if (run) await within(run, SEND_ANSWER_MS);
			const now = ledger.get(promptId);
			return now ? receiptOf(now, current(s)) : { promptId, addr: current(s).target.addr, state: 'unknown', at: new Date(d.clock.now()).toISOString(), reason: 'It is not known whether it was sent.' };
		} finally {
			if (!sending.has(promptId)) giveBack(current(s));
		}
	}

	async function onStop(ls: LinkState, m: Extract<FeatureMessage, { t: 'term.stop' }>): Promise<void> {
		try {
			const t = d.herdr.terminal(m.addr);
			if (!t) return err(ls, m.reqId, 'unknown-terminal', `Could not find ${m.addr}.`);
			const tg = targetOf(t, bindings);
			if (m.how === 'interrupt') {
				const s = tg.via !== 'none' ? sessions.get(tg.key) : undefined;
				// Through its open session (Codex is stopped in its thread), else the terminal.
				if (s?.conv) await s.conv.interrupt(m.addr);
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
		return keep(ensure(tg.key, tg));
	}

	function giveBack(s: Sess | null): void {
		if (s && sessions.get(s.key) === s && !s.links.size) release(s);
	}

	/** Waits (up to READY_MS) for a borrowed session's source to load, and a moment more for a replayed request. */
	async function ready(s: Sess): Promise<void> {
		if (!s.conv || s.conv.loaded) return;
		await new Promise<void>((r) => onLoaded(s, READY_MS, r));
		// Codex replays a waiting request right after thread/resume answers.
		await new Promise((r) => d.clock.after(200, () => r(undefined)));
	}

	async function engineAnswer(addr: string, requestId: string, a: WaitingAnswer | 'approve' | 'deny', origin: string, once: boolean): Promise<AnswerResult> {
		/** One line per answer: who, what to, what was approved, and how it went. */
		const done = (r: AnswerResult, card?: PendingRequest | null): AnswerResult => {
			const what = typeof a === 'string' ? `${a}${once ? ' once' : ''}` : JSON.stringify(a);
			log('info', `session: ${origin} answers ${requestId} on ${addr} with ${what}${card?.id === requestId ? ` ("${summaryOf(card)}")` : ''}: ${r.outcome}${r.code ? ` (${r.code})` : ''}`);
			return r;
		};
		// Voice, CoS and the CLI answer only with requireTap off (04 §6).
		if (d.settings.get().requireTap) return done({ outcome: 'refused', code: 'tap-required', error: WHY.tapRequired });
		const s = borrow(addr);
		if (!s) return done({ outcome: 'gone', code: 'request-gone', error: 'Already answered' });
		try {
			await ready(s);
			// Allow always is the default: the lasting approval when one is offered (§7, §11), unless "just this once".
			const w = a === 'approve' || a === 'deny' ? verdict(s, a, !once) : a;
			const card = pendingOf(s);
			return done(answer(s, requestId, w), card);
		} finally {
			giveBack(s);
		}
	}

	async function enginePending(addr: string): Promise<PendingRequest | null> {
		const s = borrow(addr);
		if (!s) return null;
		try {
			await ready(s);
			return pendingOf(s);
		} finally {
			giveBack(s);
		}
	}

	async function engineAnswerText(addr: string): Promise<string | null> {
		const s = borrow(addr);
		if (!s) return null;
		try {
			const held = !!s.conv?.loaded;
			await ready(s);
			// Asked again (the page asks again while there is none): Claude writes its answer just after it says
			// done, so a session already held reads its source now, for the next ask.
			if (held) s.conv?.look();
			return s.conv?.answerText() ?? null;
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
		const { requireTap, parkAfterSec, live, liveOptions } = d.settings.get();
		return { t: 'host.settings', requireTap, parkAfterSec, ...(live && liveOptions ? { live, liveOptions: { cos: [...liveOptions.cos], codex: [...liveOptions.codex], claude: [...liveOptions.claude] } } : {}) };
	}

	function broadcastSettings(): void {
		for (const ls of links) if (ls.link.features.has('session')) ls.link.send(settingsMessage());
		// Answerable.voice follows the setting.
		for (const s of sessions.values()) schedule(s);
		touch();
	}

	// What the queue file holds goes on from here, with no device connected.
	queue?.restore();
	settleQueue();

	return {
		extras(t): TermExtras {
			const tg = targetOf(t, bindings);
			const s = tg.via === 'none' ? undefined : sessions.get(tg.key);
			const ended = lastTurnEnd(t, s);
			const agentKey = queueAgent(tg);
			const held = queue && agentKey ? queue.rows(agentKey).filter((r) => r.state !== 'sending').length : 0;
			const more = { ...(ended ? { lastTurnEndedAt: ended } : {}), ...(held ? { heldMessages: held } : {}) };
			if (tg.via === 'none') return { ...(tg.why ? { sessionWhy: tg.why } : {}), ...more };
			const p = s ? pendingOf(s) : null;
			const agent = tg.via === 'transcript' ? 'claude-code' : 'codex';
			if (!p || (tg.via === 'transcript' && t.status?.state !== 'blocked')) return { session: agent, ...more };
			return { session: agent, ...more, request: { id: p.id, kind: p.kind, summary: summaryOf(p), decidable: p.kind === 'codex-command' && p.state === 'open' && decidable(p.decisions) } };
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
			const ls: LinkState = { link, open: new Set(), subs: new Map<string, number>() };
			links.add(ls);
			if (link.features.has('session')) link.send(settingsMessage());
			const by = link.device.name;
			const run = (p: Promise<void>) => void p.catch((e: unknown) => log('warn', `session: ${String(e)}`));
			return {
				message(m) {
					switch (m.t) {
						case 'session.open':
							// v1's way to follow a session; protocol 3 subscribes instead.
							return err(ls, m.reqId, 'unsupported', 'Sessions are followed by a protocol 3 subscription.');
						case 'session.close':
							return;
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
						case 'session.readImage':
							return run(readImage(ls, m));
						case 'session.complete':
						case 'session.item':
							return err(ls, m.reqId, 'unsupported', 'Not supported yet');
						case 'term.decide': {
							const s = borrow(m.addr);
							if (!s) return err(ls, m.reqId, 'request-gone', 'Already answered');
							// The notification's buttons: one tap is one decision, never the lasting one.
							return run(onAnswer(ls, m.reqId, s, m.requestId, verdict(s, m.decision, false)).finally(() => giveBack(s)));
						}
						case 'term.pending':
							// The CLI's `gjetr pending` (CoS reads what it would approve).
							return run(engineWaiting(m.addr).then((waiting) => ls.link.send({ t: 'term.waiting', reqId: m.reqId, waiting })));
						case 'term.answer':
							// The CLI's `gjetr answer`: the engine's way, with its gate, claim and lasting option.
							return run(engineAnswer(m.addr, m.requestId, m.answer, `${link.device.kind} ${link.device.name}`, m.once === true).then((r) => {
								if (r.outcome === 'sent') return ls.link.send({ t: 'session.answered', reqId: m.reqId, ok: true, outcome: 'sent', ...(r.sent ? { sent: r.sent } : {}) });
								if (r.code === 'request-gone' || r.outcome === 'gone') return ls.link.send({ t: 'session.answered', reqId: m.reqId, ok: false, outcome: 'gone', error: r.error ?? 'Already answered' });
								return err(ls, m.reqId, r.code ?? 'unavailable', r.error ?? 'Not sent.');
							}));
						case 'host.setting':
							if (!TAP_KINDS.has(link.device.kind)) return err(ls, m.reqId, 'tap-required', 'This setting is changed from the app.');
							if (m.requireTap === undefined && m.parkAfterSec === undefined && m.live === undefined) return err(ls, m.reqId, 'bad-setting', 'No setting given.');
							if (m.live !== undefined) {
								const now = d.settings.get();
								if (!now.live || !now.liveOptions?.[m.live.kind].includes(m.live.provider)) return err(ls, m.reqId, 'bad-setting', `This host does not offer ${m.live.provider} there.`);
								d.settings.set({ live: { ...now.live, [m.live.kind]: m.live.provider } });
								d.log?.('info', `live: ${m.live.kind} is ${m.live.provider} from the next call (set from ${link.device.name})`);
							}
							d.settings.set({ ...(m.requireTap !== undefined ? { requireTap: m.requireTap } : {}), ...(m.parkAfterSec !== undefined ? { parkAfterSec: m.parkAfterSec } : {}) });
							broadcastSettings();
							return ls.link.send({ t: 'ack', reqId: m.reqId });
						case 'term.start':
							return run(onStart(ls, m, by));
						case 'term.stop':
							return run(onStop(ls, m));
						case 'agent.read':
							return run(onAgentRead(ls, m));
						case 'agent.screen':
							return run(onAgentScreen(ls, m));
						case 'agent.send':
							return run(onAgentSend(ls, m, by));
						case 'agent.receipt':
							return run(onAgentReceipt(ls, m));
						case 'claude.hook':
							if (!d.hook) return err(ls, m.reqId, 'unavailable', 'The hook cannot be installed from here.');
							return run(d.hook(m.machine ?? null, m.action).then((r) => ls.link.send({ t: 'claude.hook.state', reqId: m.reqId, ...r } as HostBody)));
						case 'ui.focus':
							d.focus?.(link.device, m);
							return;
					}
				},
				sub(sub, addr, epoch, rev) {
					if (!link.v3) return;
					openSession(ls, { sub, ...(epoch !== undefined ? { epoch } : {}), ...(rev !== undefined ? { rev } : {}) }, addr);
				},
				unsub(sub) {
					const key = [...ls.subs].find(([, n]) => n === sub)?.[0];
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
			answerText: engineAnswerText,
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
					return (await deliver(s, { promptId, text, by: origin === 'voice' ? 'talt' : 'CoS' }, working(s) ? 'steer' : 'now')).receipt;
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

/** An image's type by how its base64 starts, for one the transcript gave none: the types a shell serves. */
export function sniffedImageType(base64: string): string | null {
	if (base64.startsWith('iVBORw0KGgo')) return 'image/png';
	if (base64.startsWith('/9j/')) return 'image/jpeg';
	if (base64.startsWith('R0lGOD')) return 'image/gif';
	if (base64.startsWith('UklGR')) return 'image/webp';
	return null;
}
