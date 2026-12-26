// SessionService (design 05, 5.5): the module behind session.*, one per host. It answers what links ask of the
// sessions the host holds (./held.ts finds them, follows them and lets them go), keeps the prompt rows, and
// answers requests under the approval rule. The workspace reads Term.session/sessionWhy/request from it.
import { posix } from 'node:path';
import type { FeatureLink, FeatureMessage } from '@gjetr/engine';
import { isAgentTerminal, machineOf, parseTerminal, type HerdrChange, type HerdrTerminal } from '@gjetr/herdr';
import type { HostBody } from '@gjetr/protocol';
import { MAX_MESSAGE_BYTES } from '@gjetr/protocol';
import {
	firstLine, markdownFileReferences, utf8Length, WIRE_LIMITS,
	type CodexDecision, type PendingRequest, type PromptRow, type SessionInfo, type WaitingAnswer,
} from '@gjetr/conversation';
import type { SessionFeature } from '../herdr/front.ts';
import type { TermExtras } from '../herdr/workspaceFeed.ts';
import { promptHash, RESTARTED, SendLedger, UNRECORDED, type LedgerEntry } from './ledger.ts';
import { EMPTY_MARK, timeMark } from './since.ts';
import { createHeldSessions, earlierOf, SNAPSHOT_BYTES, turnsOf, type Follower, type Session, type SessionSources } from './held.ts';
import { queueAgent, WHY, type Source } from './target.ts';
import { FirstUnconfirmed, NOT_CONFIRMED, readBindings, untilListening, type ManagedBinding, type ManagedCodex } from './managed.ts';
import { PromptHeldBack, PromptUnconfirmed } from '@gjetr/plugin/queue';
import { HostQueues, type AgentStatus } from './queue.ts';
import { Track3, type View3 } from './track3.ts';
import type { AgentPage, AgentReceipt, AgentScreen, Turn3 } from '@gjetr/protocol/v3';
import { agentArgv, LABEL_ORIGIN, LABEL_START, LABEL_START_WHAT, folderNamed, isFolderName, lookAtFolder, startWhat, type StartOptions, type Permissions, type StartRequest, type Trust } from './start.ts';
import { decidable, denyDecision, lastingDecision, sessionInfo, summaryOf } from './view.ts';
import { nothingStarted } from './hcErrors.ts';
import type { AnswerResult, Receipt } from './agent.ts';

export const ROW_LAND_MS = 20_000;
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

export interface SessionDeps extends SessionSources {
	/** For clientUserMessageId `gjetr:<hostId>:<promptId>`. */
	hostId: string;
	managed: ManagedCodex;
	settings: HostSettingsStore;
	/** ui.focus from a link: the engine's focus line (design 05 §7). */
	focus?: (device: FeatureLink['device'], m: Extract<FeatureMessage, { t: 'ui.focus' }>) => void;
	hook?: (machine: string | null, action: 'check' | 'install') => Promise<Omit<Extract<HostBody, { t: 'claude.hook.state' }>, 't' | 'reqId'>>;
	/**
	 * Design 10: the account a session runs on (`SessionInfo.account`): of its terminal, or of CoS's thread
	 * (`cos`, no terminal). `bind` is called once with a function to call when any answer may have changed.
	 */
	accounts?: SessionAccounts;
	/**
	 * Where the prompt queue is kept (ADR-0010): the host's state dir. Left out, the host has no queue and
	 * `session.prompt{when: queue}` is refused, and what was sent is remembered only until it stops.
	 */
	queueDir?: string;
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

interface LinkState {
	link: FeatureLink;
	/** The sessions it follows. */
	follows: Follower;
}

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
		/** approve is the lasting option when one is offered (05 §7), the plain one with `once`. */
		answer(addr: string, requestId: string, answer: WaitingAnswer | 'approve' | 'deny', origin: 'voice' | 'cos' | 'cli', opts?: { once?: boolean }): Promise<AnswerResult>;
		/** The first line of the last answer in the terminal's session, once its source has loaded (as `pending`). */
		answerLine(addr: string): Promise<string | null>;
		/** The last answer in the terminal's session as Markdown (its final text), for reading aloud (design 12). */
		answerText(addr: string): Promise<string | null>;
	};
	/** For tests and the CoS hc guard: is this terminal waiting on an answer now? */
	blocked(addr: string): boolean;
} {
	const log = d.log ?? (() => {});
	const links = new Set<LinkState>();
	let touch = () => {};
	let promptSeq = 0;

	const sessions = createHeldSessions(d, { view: view3, landRows, moveRows, changed: afterChange });

	const agentOf = (s: Session): 'claude-code' | 'codex' => s.conv?.agent ?? (s.target.via === 'transcript' ? 'claude-code' : 'codex');
	const terminalOf = (s: Session) => d.herdr.terminal(s.target.addr);
	/** SessionInfo, with the account the session runs on when the host knows it (design 10). */
	const infoOf = (s: Session): SessionInfo => {
		const info = sessionInfo(agentOf(s), s.conv ?? { facts: {}, raw: {} }, terminalOf(s), s.conv?.models, s.target.via === 'cos');
		const account = d.accounts?.of(s.target.via === 'cos' ? undefined : terminalOf(s), s.target.via === 'cos');
		return account ? { ...info, account } : info;
	};
	// A session's account appeared or changed: its info goes out with the next patch.
	d.accounts?.bind(() => {
		for (const s of sessions.all()) if (s.followed) sessions.schedule(s);
	});
	const working = (s: Session): boolean => s.conv?.working ?? terminalOf(s)?.status?.state === 'working';
	/** The id a prompt goes to the agent with (clientUserMessageId): this host's, so a row knows its prompt. */
	const clientIdOf = (promptId: string): string => `gjetr:${d.hostId}:${promptId}`;

	// ---------- the prompt queue (ADR-0010; ./queue.ts) ----------

	/** Every prompt sent, by promptId (./ledger.ts). */
	const ledger = new SendLedger({ clock: d.clock, log, ...(d.queueDir !== undefined ? { dir: d.queueDir } : {}) });

	const queueStatus = (agent: string): AgentStatus => {
		const tg = sessions.targetOfAgent(agent);
		if (!tg || tg.via === 'cos') return 'unknown';
		// A managed Codex with no thread yet: its first prompt starts one.
		if (tg.via === 'draft') return 'idle';
		if (tg.via === 'transcript') {
			const st = d.herdr.terminal(tg.addr)?.status?.state;
			return st === 'working' || st === 'idle' || st === 'done' || st === 'blocked' ? st : 'unknown';
		}
		const s = sessions.at(tg);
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
		// While its queue holds rows an agent's session stays read, so the queue hears the turn end with no device connected.
		hold: (agent) => sessions.stay(agent, () => queue!.poke(agent)),
		async send(agent, row, options) {
			const tg = sessions.targetOfAgent(agent);
			if (!tg) throw new Error('The agent is not running.');
			await sessions.use(tg, async (s) => {
				await sessions.ready(s);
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
			});
		},
		delivered(agent, row) {
			const s = sessions.at(sessions.targetOfAgent(agent));
			return s ? landed(s, row.promptId) : false;
		},
		changed(agent) {
			for (const s of sessions.all()) if (queueAgent(s.target) === agent) sessions.schedule(s);
			// Term.heldMessages.
			touch();
		},
	});

	/** CoS's session view is read-only: its turns come from the engine's queue, not from the view. */
	function readOnly(ls: LinkState, reqId: string, s: Session): boolean {
		if (s.target.via !== 'cos') return false;
		err(ls, reqId, 'unsupported', WHY.cosReadOnly);
		return true;
	}

	// ---------- what a session shows ----------

	/** The card a session shows for what its agent waits on now. */
	function pendingOf(s: Session): PendingRequest | null {
		return s.conv?.card(!d.settings.get().requireTap) ?? null;
	}

	function rowsOf(s: Session): PromptRow[] {
		const inAgent: PromptRow[] = (s.conv?.inAgent ?? []).map((q, i) => ({ promptId: `in-agent:${i}:${q.at}`, text: q.text.slice(0, WIRE_LIMITS.text), state: 'in-agent' as const, at: q.at || new Date(d.clock.now()).toISOString() }));
		// The host's queue: one per agent, the same rows in every session of it and on every link.
		const agent = queue ? queueAgent(s.target) : null;
		const queued = agent ? queue!.rows(agent).filter((q) => !s.rows.some((r) => r.promptId === q.promptId)) : [];
		return [...s.rows, ...queued, ...inAgent];
	}

	function problemOf(s: Session): string | null {
		if (s.target.via === 'draft') return null;
		return s.conv?.problem ?? null;
	}

	/** After a change: the workspace's Term.request and Term.lastTurnEndedAt. */
	function afterChange(s: Session): void {
		const json = JSON.stringify([pendingOf(s), s.conv?.turnEndedAt]);
		if (json !== s.sentPending) {
			s.sentPending = json;
			touch();
		}
	}

	// ---------- prompt rows (4.4) ----------

	/** The agent a session's prompts are remembered under; CoS's own thread has no queue, but its prompts go through it too. */
	const ledgerAgent = (s: Session): string => queueAgent(s.target) ?? s.key;

	/** Whether a prompt is in the conversation; once seen there, it stays so. */
	function landed(s: Session, promptId: string): boolean {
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

	function addRow(s: Session, promptId: string, text: string, by: string): PromptRow {
		const row: PromptRow = { promptId, text: text.slice(0, WIRE_LIMITS.text), ...(text.length > WIRE_LIMITS.text ? { cut: { omitted: text.length - WIRE_LIMITS.text } } : {}), state: 'sending', by, at: new Date(d.clock.now()).toISOString() };
		s.rows = [...s.rows.filter((r) => r.promptId !== promptId), row];
		sessions.schedule(s);
		return row;
	}

	function setRow(s: Session, promptId: string, change: Partial<PromptRow>): void {
		s.rows = s.rows.map((r) => (r.promptId === promptId ? { ...r, ...change } : r));
		if (change.state === 'sent' || change.state === 'unconfirmed') {
			s.rowTimers.get(promptId)?.();
			s.rowTimers.set(promptId, d.clock.after(ROW_LAND_MS, () => {
				s.rowTimers.delete(promptId);
				// Not landed in 20 s: the row goes; the terminal shows what the agent got (ADR-0003).
				if (s.rows.find((r) => r.promptId === promptId)?.state === 'sent') {
					s.rows = s.rows.filter((r) => r.promptId !== promptId);
					sessions.schedule(s);
				}
			}));
		}
		sessions.schedule(s);
	}

	function landRows(s: Session): void {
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

	/** The agent moved to its next session: what it was sent goes along. */
	function moveRows(from: Session, to: Session): void {
		const moved = from.rows.filter((r) => !to.rows.some((x) => x.promptId === r.promptId));
		to.rows = [...to.rows, ...moved];
		// A row already sent keeps its time to land.
		for (const r of moved) if (r.state === 'sent' || r.state === 'unconfirmed') setRow(to, r.promptId, { state: r.state });
	}

	// ---------- control (5.4) ----------

	async function sendPrompt(s: Session, text: string, promptId: string, when: 'now' | 'steer'): Promise<Receipt> {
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
	async function deliver(s: Session, p: { promptId: string; text: string; by?: string }, when: 'now' | 'steer'): Promise<{ receipt: Receipt; now: Session }> {
		if (p.by !== undefined) addRow(s, p.promptId, p.text, p.by);
		const before = ledger.get(p.promptId);
		// Sent once already, knowing it may arrive twice: either one there is this prompt.
		const again = before?.state === 'sent' || before?.state === 'unconfirmed';
		const mark = again ? before.mark : s.target.via === 'draft' ? EMPTY_MARK : (s.conv?.mark() ?? timeMark(d.clock.now()));
		const entry = ledger.take({ promptId: p.promptId, agent: ledgerAgent(s), addr: s.target.addr, text: p.text, state: 'sending', ...(mark ? { mark } : {}), ...(before?.once ? { once: true } : {}) });
		const receipt: Receipt = entry.once && !ledger.saved ? { state: 'refused', code: 'unavailable', error: UNRECORDED } : await sendPrompt(s, p.text, p.promptId, when);
		const { now } = s;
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

	function removeRow(s: Session, promptId: string): void {
		s.rows = s.rows.filter((x) => x.promptId !== promptId);
		s.rowTimers.get(promptId)?.();
		s.rowTimers.delete(promptId);
		sessions.schedule(s);
	}

	async function interrupt(s: Session): Promise<void> {
		if (s.conv) return s.conv.interrupt();
		await d.request('terminal.interrupt', { terminal: s.target.addr });
	}

	/** One answer to the request shown now. `requestId` must still be it; the first claim wins (U120). */
	function answer(s: Session, requestId: string, a: WaitingAnswer): AnswerResult {
		if (!s.conv) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		const r = s.conv.answer(requestId, a, !d.settings.get().requireTap);
		if (r.outcome === 'sent') {
			sessions.schedule(s);
			touch();
		}
		return r;
	}

	/** What `approve` or `deny` means for the card shown now: deny is decline, or cancel where only that is offered. */
	function verdict(s: Session, v: 'approve' | 'deny', lasting: boolean): WaitingAnswer {
		const card = pendingOf(s);
		const decisions = card?.kind === 'codex-command' ? card.decisions : [];
		if (v === 'deny') return { t: 'codex', decision: denyDecision(decisions) ?? 'decline' };
		return { t: 'codex', decision: lasting ? lastingDecision(decisions) : 'accept' };
	}

	// ---------- turns that end, terminals that are gone ----------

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
	function lastTurnEnd(t: HerdrTerminal, s: Session | undefined): string | undefined {
		const said = s?.conv?.turnEndedAt;
		const known = [turnEnds.get(t.address), t.status?.state === 'done' ? t.statusMs : null, said ? Date.parse(said) : null].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
		return known.length ? new Date(Math.max(...known)).toISOString() : undefined;
	}

	const unwatch = d.herdr.watch((c) => {
		seeTurnEnds(c);
		// After a reset one that is gone may only be on a machine that does not answer.
		if (!c.reset) for (const a of c.removed) endedTerms.add(a);
	});

	// ---------- links ----------

	const err = (ls: LinkState, reqId: string, code: string, message: string) => ls.link.send({ t: 'error', reqId, code, message: message.slice(0, 400), fatal: false });

	// ---------- protocol 3 (design 11, section 4.2) ----------

	function view3(s: Session): View3 {
		return {
			key: s.key,
			addr: s.target.addr,
			agent: agentOf(s),
			info: infoOf(s),
			turns: turnsOf(s),
			earlier: (i) => earlierOf(s, i),
			pending: pendingOf(s),
			rows: rowsOf(s),
			problem: problemOf(s),
		};
	}

	function sessionFor(ls: LinkState, reqId: string, key: string): Session | null {
		const s = ls.follows.session(key);
		if (!s) err(ls, reqId, 'stale', `Session ${key} is not open.`);
		return s;
	}

	async function earlier(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.earlier' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		const page = await sessions.page(s, m.before, m.turns, () => ls.follows.session(s.key) === s);
		if (page === 'gone') return;
		if (page === 'no-conversation') return err(ls, m.reqId, 'stale', `Session ${s.key} is not open.`);
		// `before` names no turn any more: the page has the snapshot that read gave by now; the answer is no turns.
		ls.link.rep(m.reqId, { sessionKey: s.key, turns: page.turns, earlier: page.earlier });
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
	function hold(s: Session, agent: string, promptId: string, text: string, by: string, once = false): void {
		ledger.take({ promptId, agent, addr: s.target.addr, text, state: 'queued', ...(once ? { once } : {}) });
		// Held, it would go at a time nobody could tell a repeat of it from.
		if (once && !ledger.saved) return ledger.put({ ...ledger.get(promptId)!, state: 'refused', code: 'unavailable', error: UNRECORDED });
		queue!.add(agent, promptId, text, by);
		sessions.schedule(s);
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
	async function sendTaken(s: Session, e: LedgerEntry, m: Extract<FeatureMessage, { t: 'agent.send' }>, by: string): Promise<void> {
		const refuse = (code: string, error: string): void => ledger.put({ ...ledger.get(e.promptId)!, state: 'refused', code, error });
		// Each earlier one is looked at in turn: one still being sent is waited for, and may turn out refused.
		const done = new Set<string>();
		for (let t = m.allowRepeat ? undefined : twin(e, done); t; t = twin(e, done)) {
			await sending.get(t.promptId);
			if (!had(ledger.get(t.promptId) ?? t)) continue;
			await sessions.ready(s);
			// Only the end of the turn it landed in says that the same words now are meant anew. While it is not
			// known to have landed, another turn's end says nothing of it.
			landed(s.now, t.promptId);
			const then = ledger.get(t.promptId) ?? t;
			if (d.clock.now() - Date.parse(then.at) >= REPEAT_LEAST_MS && then.landed !== undefined && s.now.conv?.endedWith(then.landed, then.mark)) {
				done.add(then.promptId);
				continue;
			}
			return ledger.put({ ...ledger.get(e.promptId)!, state: 'repeat', repeatOf: then.promptId });
		}
		await sessions.ready(s);
		const { now } = s;
		if (!sessions.holds(now)) return refuse('exited', 'The session ended before it was sent.');
		if (m.when !== 'queue') return void (await deliver(now, { promptId: m.promptId, text: m.text, by }, m.when));
		if (!queue) return refuse('unsupported', 'This host has no queue.');
		const status = queueStatus(e.agent);
		// At rest with nothing before it, it goes straight away, and the receipt is the send's own.
		if ((status === 'idle' || status === 'done') && !queue.rows(e.agent).some((r) => r.state === 'queued' || r.state === 'sending')) {
			const { receipt } = await deliver(now, { promptId: m.promptId, text: m.text, by }, 'now');
			if (receipt.state !== 'refused' || (receipt.code !== 'busy' && receipt.code !== 'blocked')) return;
		}
		hold(s.now, e.agent, m.promptId, m.text, by, true);
	}

	/** Terminals known to have ended that hc's state no longer holds. hc gives no address twice. */
	const endedTerms = new Set<string>();
	const hasEnded = (addr: string): boolean => {
		const t = d.herdr.terminal(addr);
		return t ? t.state !== 'live' : endedTerms.has(addr);
	};

	/** What is known of a prompt now. `s`: its agent's session, when it is held. */
	function receiptOf(e: LedgerEntry, s: Session | null): AgentReceipt {
		if (e.state === 'repeat') {
			const first = ledger.get(e.repeatOf!);
			return first ? { ...receiptOf(first, s), promptId: e.promptId, repeatOf: first.promptId } : { promptId: e.promptId, addr: e.addr, at: e.at, state: 'unknown', reason: 'It repeated an earlier prompt that is no longer remembered.', repeatOf: e.repeatOf! };
		}
		const say = (state: AgentReceipt['state'], reason?: string, code?: string): AgentReceipt => ({
			promptId: e.promptId, addr: sessions.targetOfAgent(e.agent)?.addr ?? e.addr, state, at: e.at, ...(e.started !== undefined ? { started: e.started } : {}),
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
				return hasEnded(sessions.targetOfAgent(e.agent)?.addr ?? e.addr) ? say('unknown', 'Its agent ended before the conversation showed it.') : say('handed-over');
			case 'unconfirmed':
				return say('unknown', e.error ?? 'The agent has not confirmed it got it.');
			case 'queued':
				return say('not-sent', 'It was taken out of the queue.', 'removed');
			case 'refused':
				return say('not-sent', e.error ?? 'Not sent.', e.code ?? 'unavailable');
		}
	}

	async function onAgentRead(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.read' }>): Promise<void> {
		const found = reach(m.addr);
		if ('code' in found) return err(ls, m.reqId, found.code, found.reason);
		await sessions.use(found.tg, async (asked) => {
			await sessions.ready(asked);
			const s = asked.now;
			// A managed Codex nothing was said to has no conversation to wait for: it is read as an empty one.
			if (s.conv && !s.conv.loaded) return err(ls, m.reqId, 'not-ready', s.conv.problem ?? 'The session is still being read. Ask again.');
			let turns = turnsOf(s);
			let from = turns.length;
			if (m.before !== undefined) {
				const page = await sessions.page(s, m.before, m.turns, () => true);
				if (page === 'gone') return err(ls, m.reqId, 'not-ready', 'The session changed while it was read. Ask again.');
				if (page === 'no-conversation' || !page.found) return err(ls, m.reqId, 'stale', `The session has no turn ${m.before} now.`);
				({ turns, from } = page);
			}
			const cut = Track3.from(turns, m.turns, SNAPSHOT_BYTES);
			const problem = problemOf(s);
			ls.link.rep(m.reqId, {
				sessionKey: s.key, addr: s.target.addr, agent: agentOf(s), info: infoOf(s),
				turns: turns.slice(cut), earlier: earlierOf(s, m.before === undefined ? cut : from + cut),
				pending: pendingOf(s), messages: messagesOf(s), ...(problem ? { problem: problem.slice(0, 400) } : {}),
			} satisfies AgentPage);
		});
	}

	/** The prompts on their way to a session, oldest first: what the ledger knows, and the rows it does not. */
	function messagesOf(s: Session): AgentPage['messages'] {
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
		if (!t || (d.allow && !d.allow(t))) return err(ls, m.reqId, 'unknown-terminal', `Could not find ${m.addr}.`);
		// A managed Codex shows itself in its TUI, not in its server's terminal.
		const tg = sessions.targetOf(t);
		const addr = tg.via === 'none' ? t.address : tg.addr;
		if (tg.via === 'none' && !isAgentTerminal(t)) return err(ls, m.reqId, 'not-agent', `${m.addr} runs no agent.`);
		try {
			const r = await d.request<{ text?: unknown; complete?: unknown }>('terminal.read', { terminal: addr, lines: m.lines ?? 0 });
			const text = typeof r?.text === 'string' ? r.text : '';
			const partial = r?.complete === false || text.length > SCREEN_CHARS;
			ls.link.rep(m.reqId, { addr, text: text.slice(-SCREEN_CHARS), at: new Date(d.clock.now()).toISOString(), ...(partial ? { partial: true } : {}) } satisfies AgentScreen);
		} catch (e) {
			err(ls, m.reqId, (e as { kind?: unknown } | null)?.kind === 'not_found' ? 'unknown-terminal' : 'unavailable', e instanceof Error ? e.message : String(e));
		}
	}

	/** The session a terminal's address reaches, or why there is none. */
	function reach(addr: string): { tg: Source; agent: string } | { code: string; reason: string } {
		const t = d.herdr.terminal(addr);
		if (!t) return { code: 'unknown-terminal', reason: `Could not find ${addr}.` };
		if (t.state !== 'live') return { code: 'exited', reason: `${addr} has ended.` };
		const tg = sessions.targetOf(t);
		const agent = queueAgent(tg);
		if (tg.via === 'none' || !agent) return { code: 'no-session', reason: tg.via === 'none' && tg.why ? tg.why : 'No session view for this terminal.' };
		return { tg, agent };
	}

	async function onAgentSend(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.send' }>, by: string): Promise<void> {
		const reply = (r: AgentReceipt): void => {
			log('info', `session: ${ls.link.device.kind} ${by} sends ${m.promptId} to ${m.addr} (${m.text.length} characters, "${firstLine(m.text, 80)}"): ${r.state}${r.code ? ` (${r.code})` : ''}${r.repeatOf ? `, repeat of ${r.repeatOf}` : ''}`);
			ls.link.rep(m.reqId, r);
		};
		const found = reach(m.addr);
		if ('code' in found) return reply({ promptId: m.promptId, addr: m.addr, at: new Date(d.clock.now()).toISOString(), state: 'not-sent', ...found });
		const { tg, agent } = found;
		const known = ledger.get(m.promptId);
		if (known && !samePrompt(known, agent, m.text)) return err(ls, m.reqId, 'prompt-id-used', ID_USED);
		await sessions.use(tg, async (s) => {
			if (!known || (!had(known) && (known.state !== 'repeat' || m.allowRepeat))) {
				// Taken on, and on disk, before anything is waited for: another like it that comes now finds it.
				const e = ledger.take({ promptId: m.promptId, agent, addr: m.addr, text: m.text, state: 'claimed', once: true });
				const run = sendTaken(s, e, m, by).catch((x: unknown) => {
					const now = ledger.get(m.promptId)!;
					ledger.put({ ...now, state: now.state === 'claimed' ? 'refused' : 'unconfirmed', error: x instanceof Error ? x.message : String(x) });
				}).finally(() => void sending.delete(m.promptId));
				sending.set(m.promptId, run);
			}
			const run = sending.get(m.promptId);
			if (run) await within(run, SEND_ANSWER_MS);
			reply(receiptOf(ledger.get(m.promptId)!, s.now));
			// In use until the prompt has gone, also when the answer could not wait for it.
			await run;
		});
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
		const tell = (s: Session | null): void => ls.link.rep(m.reqId, receiptOf(ledger.get(m.promptId) ?? e, s));
		const tg = sessions.targetOfAgent(e.agent);
		if (!tg) return tell(null);
		await sessions.use(tg, async (s) => {
			const open = (x: LedgerEntry | undefined): boolean => !!x && x.landed === undefined && (x.state === 'sending' || x.state === 'sent' || x.state === 'unconfirmed');
			if (open(e.repeatOf ? ledger.get(e.repeatOf) : e)) await sessions.ready(s);
			tell(s.now);
		});
	}

	/** `session.queue`: an action on a row of the host's queue, or on a prompt sent from here that was not confirmed. */
	async function onQueue(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.queue' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s || readOnly(ls, m.reqId, s)) return;
		const agent = queueAgent(s.target);
		if (queue && agent && queue.has(agent, m.promptId)) {
			const r = await queue.act(agent, m.promptId, m.action);
			settleQueue();
			sessions.schedule(s);
			return r.ok ? ls.link.send({ t: 'ack', reqId: m.reqId }) : err(ls, m.reqId, r.code, r.error);
		}
		const row = s.rows.find((r) => r.promptId === m.promptId && (r.state === 'unconfirmed' || r.state === 'failed'));
		if (!row) return err(ls, m.reqId, 'stale', 'That prompt is no longer waiting.');
		if (m.action === 'retry') {
			// Whether it has arrived since: the row goes when the conversation shows it.
			landRows(s);
			sessions.schedule(s);
			return ls.link.send({ t: 'ack', reqId: m.reqId });
		}
		if (m.action === 'edit' || m.action === 'discard') {
			s.rows = s.rows.filter((r) => r.promptId !== m.promptId);
			sessions.schedule(s);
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
		if (ls.follows.session(s.key) === s) ls.link.send({ t: 'session.image', reqId: m.reqId, mediaType, data: bytes.data });
	}

	async function readMarkdown(ls: LinkState, m: Extract<FeatureMessage, { t: 'session.readMarkdown' }>): Promise<void> {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (!s) return;
		// Its words and its plans (Claude's ExitPlanMode), as the page shows them.
		const md = (e: Turn3['entries'][number]): string | null =>
			e.kind === 'text' ? e.text : e.kind === 'tool' && e.name.toLowerCase() === 'exitplanmode' && typeof e.input.plan === 'string' ? e.input.plan : null;
		const linked = turnsOf(s).some((turn) => turn.entries.some((e) => {
			const text = md(e);
			return text !== null && /\.md/i.test(text) && markdownFileReferences(text).some((file) => file.path === m.reference);
		}));
		if (!linked) return err(ls, m.reqId, 'unlinked-file', 'This file is no longer linked from the session.');
		const cwd = s.conv?.facts.cwd || terminalOf(s)?.cwd || '';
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
		if (ls.follows.session(s.key) === s) ls.link.send(result);
	}

	async function onAnswer(ls: LinkState, reqId: string, s: Session, requestId: string, a: WaitingAnswer): Promise<void> {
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
			if (folders) ls.link.rep(m.reqId, { message, folders }, code);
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
	function firstMessage(b: ManagedBinding, promptId: string, text: string, by: string): Promise<AgentReceipt> {
		const agent = `codex:${b.bindingId}`;
		const tg = sessions.targetOfAgent(agent) ?? { via: 'draft' as const, key: `codex:${b.bindingId}:new`, addr: b.server, binding: b };
		return new Promise((answer, fail) => {
			sessions.use(tg, async (s) => {
				const known = ledger.get(promptId);
				if ((!known || !had(known)) && tg.via === 'draft') {
					const e = ledger.take({ promptId, agent, addr: b.server, text, state: 'claimed', once: true });
					const run = (async () => {
						await untilListening(d.connectCodex, b.sock, d.clock);
						await deliver(s.now, { promptId, text, by }, 'now');
					})().catch((x: unknown) => {
						const now = ledger.get(promptId) ?? e;
						ledger.put({ ...now, state: now.state === 'claimed' ? 'refused' : 'unconfirmed', error: x instanceof Error ? x.message : String(x) });
					}).finally(() => void sending.delete(promptId));
					sending.set(promptId, run);
				}
				const run = sending.get(promptId);
				if (run) await within(run, SEND_ANSWER_MS);
				const now = ledger.get(promptId);
				answer(now ? receiptOf(now, s.now) : { promptId, addr: s.now.target.addr, state: 'unknown', at: new Date(d.clock.now()).toISOString(), reason: 'It is not known whether it was sent.' });
				// In use until the prompt has gone, also when the answer could not wait for it.
				await run;
			}).catch(fail);
		});
	}

	async function onStop(ls: LinkState, m: Extract<FeatureMessage, { t: 'term.stop' }>): Promise<void> {
		try {
			const t = d.herdr.terminal(m.addr);
			if (!t) return err(ls, m.reqId, 'unknown-terminal', `Could not find ${m.addr}.`);
			const tg = sessions.targetOf(t);
			if (m.how === 'interrupt') {
				const s = sessions.at(tg);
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

	/** The session a terminal shows, for one use; null when it shows none. */
	function sourceAt(addr: string): Source | null {
		const t = d.herdr.terminal(addr);
		const tg = t && sessions.targetOf(t);
		return tg && tg.via !== 'none' ? tg : null;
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
		const tg = sourceAt(addr);
		if (!tg) return done({ outcome: 'gone', code: 'request-gone', error: 'Already answered' });
		return sessions.ask(tg, (s) => {
			// Allow always is the default: the lasting approval when one is offered (§7, §11), unless "just this once".
			const w = a === 'approve' || a === 'deny' ? verdict(s, a, !once) : a;
			const card = pendingOf(s);
			return done(answer(s, requestId, w), card);
		});
	}

	async function enginePending(addr: string): Promise<PendingRequest | null> {
		const tg = sourceAt(addr);
		return tg ? sessions.ask(tg, pendingOf) : null;
	}

	async function engineAnswerText(addr: string): Promise<string | null> {
		const tg = sourceAt(addr);
		if (!tg) return null;
		return sessions.ask(tg, (s, cold) => {
			// Asked again (the page asks again while there is none): Claude writes its answer just after it says
			// done, so a session already held reads its source now, for the next ask.
			if (!cold) s.conv?.look();
			return s.conv?.answerText() ?? null;
		});
	}

	async function engineAnswerLine(addr: string): Promise<string | null> {
		const tg = sourceAt(addr);
		return tg ? sessions.ask(tg, (s) => s.conv?.answerLine() ?? null) : null;
	}

	async function engineWaiting(addr?: string): Promise<Array<{ addr: string; name?: string; request: PendingRequest }>> {
		const terms = addr ? [d.herdr.terminal(addr)].filter((t): t is HerdrTerminal => !!t) : d.herdr.terminals();
		const out: Array<{ addr: string; name?: string; request: PendingRequest }> = [];
		for (const t of terms) {
			if (t.state !== 'live' || (!addr && sessions.hidden(t))) continue;
			const tg = sessions.targetOf(t);
			if (tg.via !== 'thread' && tg.via !== 'transcript') continue;
			// Without an addr: the ones hc says are blocked, and the ones whose open session has a card.
			const known = sessions.at(tg);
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
		for (const ls of links) ls.link.send(settingsMessage());
		// Answerable.voice follows the setting.
		for (const s of sessions.all()) sessions.schedule(s);
		touch();
	}

	// What the queue file holds goes on from here, with no device connected.
	queue?.restore();
	settleQueue();

	return {
		extras(t): TermExtras {
			const tg = sessions.targetOf(t);
			const s = sessions.at(tg);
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
		hidden: sessions.hidden,
		bind(fn) {
			touch = fn;
		},
		join(link) {
			const ls: LinkState = { link, follows: sessions.follower(link) };
			links.add(ls);
			link.send(settingsMessage());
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
							const tg = sourceAt(m.addr);
							if (!tg) return err(ls, m.reqId, 'request-gone', 'Already answered');
							// The notification's buttons: one tap is one decision, never the lasting one.
							return run(sessions.use(tg, (s) => onAnswer(ls, m.reqId, s, m.requestId, verdict(s, m.decision, false))));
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
				sub: ls.follows.follow,
				unsub: ls.follows.unfollow,
				close() {
					links.delete(ls);
					ls.follows.close();
				},
			};
		},
		close() {
			unwatch();
			queue?.close();
			sessions.close();
			links.clear();
		},
		blocked(addr) {
			const t = d.herdr.terminal(addr);
			if (t?.status?.state === 'blocked') return true;
			const s = t && sessions.at(sessions.targetOf(t));
			return !!(s && pendingOf(s));
		},
		engine: {
			pending: enginePending,
			answerLine: engineAnswerLine,
			answerText: engineAnswerText,
			waiting: engineWaiting,
			answer(addr, requestId, a, origin, opts) {
				return engineAnswer(addr, requestId, a, origin, opts?.once === true);
			},
		},
	};
}

/** An image's type by how its base64 starts, for one the transcript gave none: the types a shell serves. */
export function sniffedImageType(base64: string): string | null {
	if (base64.startsWith('iVBORw0KGgo')) return 'image/png';
	if (base64.startsWith('/9j/')) return 'image/jpeg';
	if (base64.startsWith('R0lGOD')) return 'image/gif';
	if (base64.startsWith('UklGR')) return 'image/webp';
	return null;
}
