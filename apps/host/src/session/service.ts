// SessionService (design 05, 5.5): the module behind session.*, one per host. It answers what links ask of the
// sessions the host holds, and hands on: finding, following and letting go of a session to ./held.ts, prompts to
// ./prompts.ts, starts to ./start.ts. What an agent waits on is answered here, under the approval rule. The
// workspace reads Term.session/sessionWhy/request from it.
import { posix } from 'node:path';
import type { FeatureLink, FeatureMessage } from '@gjetr/engine';
import { isAgentTerminal, type HerdrTerminal } from '@gjetr/herdr';
import type { HostBody } from '@gjetr/protocol';
import { MAX_MESSAGE_BYTES } from '@gjetr/protocol';
import {
	firstLine, markdownFileReferences, utf8Length, WIRE_LIMITS,
	type CodexDecision, type PendingRequest, type SessionInfo, type WaitingAnswer,
} from '@gjetr/conversation';
import type { SessionFeature } from '../herdr/front.ts';
import type { TermExtras } from '../herdr/workspaceFeed.ts';
import { createHeldSessions, earlierOf, SNAPSHOT_BYTES, turnsOf, type Follower, type Session, type SessionSources } from './held.ts';
import { WHY, type Source } from './target.ts';
import type { ManagedCodex } from './managed.ts';
import { createPrompts } from './prompts.ts';
import { Track3, type View3 } from './track3.ts';
import type { AgentPage, AgentReceipt, AgentScreen, Turn3 } from '@gjetr/protocol/v3';
import type { Permissions } from './agentArgv.ts';
import { createEnded } from './ended.ts';
import { createStarts } from './start.ts';
import { decidable, denyDecision, lastingDecision, sessionInfo, summaryOf } from './view.ts';
import type { AnswerResult, Outcome } from './agent.ts';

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

	const sessions = createHeldSessions(d, { view: view3, read: (s) => prompts.land(s), moves: (s, next) => prompts.move(s, next), changed: afterChange });
	const ended = createEnded(d.herdr);
	const prompts = createPrompts({
		sessions, ended, herdr: d.herdr, managed: d.managed, connectCodex: d.connectCodex, clock: d.clock, hostId: d.hostId, log,
		dir: d.queueDir, turnGraceMs: d.queueTurnGraceMs,
		// Term.heldMessages.
		queueChanged: () => touch(),
	});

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

	// ---------- what a session shows ----------

	/** The card a session shows for what its agent waits on now. */
	function pendingOf(s: Session): PendingRequest | null {
		return s.conv?.card(!d.settings.get().requireTap) ?? null;
	}

	function problemOf(s: Session): string | null {
		if (s.target.via === 'draft') return null;
		return s.conv?.problem ?? null;
	}

	/** What the workspace last showed of a session: its Term.request, and when its last turn ended. */
	const shown = new WeakMap<Session, string>();
	const NOTHING = JSON.stringify([null, undefined]);
	/** After a change: the workspace hears of it when it shows any of it. */
	function afterChange(s: Session): void {
		const json = JSON.stringify([pendingOf(s), s.conv?.turnEndedAt]);
		if (json === (shown.get(s) ?? NOTHING)) return;
		shown.set(s, json);
		touch();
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

	// ---------- links ----------

	const err = (ls: LinkState, reqId: string, code: string, message: string) => ls.link.send({ t: 'error', reqId, code, message: message.slice(0, 400), fatal: false });
	const ack = (ls: LinkState, reqId: string) => ls.link.send({ t: 'ack', reqId });
	/** Tells the link how what it asked for went. */
	const done = (ls: LinkState, reqId: string) => (r: Outcome): void => (r.ok ? ack(ls, reqId) : err(ls, reqId, r.code, r.error));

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
			rows: prompts.rows(s),
			problem: problemOf(s),
		};
	}

	function sessionFor(ls: LinkState, reqId: string, key: string): Session | null {
		const s = ls.follows.session(key);
		if (!s) err(ls, reqId, 'stale', `Session ${key} is not open.`);
		return s;
	}

	/** The session it follows by that key, to write to: CoS's is read-only, its turns come from the engine's queue. */
	function writable(ls: LinkState, m: { reqId: string; sessionKey: string }): Session | null {
		const s = sessionFor(ls, m.reqId, m.sessionKey);
		if (s?.target.via !== 'cos') return s;
		err(ls, m.reqId, 'unsupported', WHY.cosReadOnly);
		return null;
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
				pending: pendingOf(s), messages: prompts.onItsWay(s), ...(problem ? { problem: problem.slice(0, 400) } : {}),
			} satisfies AgentPage);
		});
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
	function reach(addr: string): { tg: Source } | { code: string; reason: string } {
		const t = d.herdr.terminal(addr);
		if (!t) return { code: 'unknown-terminal', reason: `Could not find ${addr}.` };
		if (t.state !== 'live') return { code: 'exited', reason: `${addr} has ended.` };
		const tg = sessions.targetOf(t);
		return tg.via === 'none' ? { code: 'no-session', reason: tg.why ?? 'No session view for this terminal.' } : { tg };
	}

	async function onAgentSend(ls: LinkState, m: Extract<FeatureMessage, { t: 'agent.send' }>, by: string): Promise<void> {
		const reply = (r: AgentReceipt): void => {
			log('info', `session: ${ls.link.device.kind} ${by} sends ${m.promptId} to ${m.addr} (${m.text.length} characters, "${firstLine(m.text, 80)}"): ${r.state}${r.code ? ` (${r.code})` : ''}${r.repeatOf ? `, repeat of ${r.repeatOf}` : ''}`);
			ls.link.rep(m.reqId, r);
		};
		const found = reach(m.addr);
		if ('code' in found) return reply({ promptId: m.promptId, addr: m.addr, at: new Date(d.clock.now()).toISOString(), state: 'not-sent', ...found });
		await prompts.sendTo(found.tg, m.addr, { promptId: m.promptId, text: m.text, by }, { when: m.when, allowRepeat: m.allowRepeat }, (r) => ('ok' in r ? err(ls, m.reqId, r.code, r.error) : reply(r)));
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

	async function onSetting(ls: LinkState, s: Session, m: Extract<FeatureMessage, { t: 'session.setting' }>): Promise<void> {
		done(ls, m.reqId)(s.conv ? await s.conv.setting(m.setting, m.value, m.scope) : { ok: false, code: 'unsupported', error: 'Not changeable from here yet' });
	}

	// ---------- term.start (./start.ts) ----------

	const starts = createStarts({
		herdr: d.herdr, request: d.request, clock: d.clock, hostId: d.hostId, managed: d.managed, permissions: d.permissions, log, ended,
		notes: prompts.startNotes, firstMessages: prompts.firstMessages,
	});

	async function onStart(ls: LinkState, m: Extract<FeatureMessage, { t: 'term.start' }>): Promise<void> {
		const r = await starts.start(m, ls.link.device);
		if (!('code' in r)) ls.link.send({ t: 'term.started', reqId: m.reqId, lineId: `hc:${r.addr}`, ...r });
		else if (r.folders) ls.link.rep(m.reqId, { message: r.message, folders: r.folders }, r.code);
		else err(ls, m.reqId, r.code, r.message);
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
			ack(ls, m.reqId);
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

	// Prompts still queued go on from here, with nobody connected.
	prompts.restore();

	return {
		extras(t): TermExtras {
			const tg = sessions.targetOf(t);
			const s = sessions.at(tg);
			const turnEnded = ended.lastTurn(t, s?.conv?.turnEndedAt);
			const held = prompts.waiting(tg);
			const more = { ...(turnEnded ? { lastTurnEndedAt: turnEnded } : {}), ...(held ? { heldMessages: held } : {}) };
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
			const write = (m: { reqId: string; sessionKey: string }, fn: (s: Session) => Promise<void>): void => {
				const s = writable(ls, m);
				if (s) run(fn(s));
			};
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
							return write(m, (s) => prompts.send(s, { promptId: m.promptId, text: m.text, by }, m.when, done(ls, m.reqId)));
						case 'session.queue':
							return write(m, (s) => prompts.act(s, m.promptId, m.action, done(ls, m.reqId)));
						case 'session.answer':
							return write(m, (s) => onAnswer(ls, m.reqId, s, m.requestId, m.answer));
						case 'session.interrupt':
							return write(m, (s) => interrupt(s).then(() => ack(ls, m.reqId), (e: unknown) => err(ls, m.reqId, 'unavailable', String(e))));
						case 'session.setting':
							return write(m, (s) => onSetting(ls, s, m));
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
							return ack(ls, m.reqId);
						case 'term.start':
							return run(onStart(ls, m));
						case 'term.stop':
							return run(onStop(ls, m));
						case 'agent.read':
							return run(onAgentRead(ls, m));
						case 'agent.screen':
							return run(onAgentScreen(ls, m));
						case 'agent.send':
							return run(onAgentSend(ls, m, by));
						case 'agent.receipt':
							return run(prompts.receipt(m.promptId, (r) => ('ok' in r ? err(ls, m.reqId, r.code, r.error) : ls.link.rep(m.reqId, r))));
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
			ended.close();
			prompts.close();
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
