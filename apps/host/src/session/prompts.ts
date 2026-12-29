// A prompt from taken on to landed, however it came: typed in the app, by address from a client that follows no
// session, through the agent's queue, or as the first message of a start. Each is on disk before it is typed, so
// none is typed twice by itself, also by a host that stopped in the middle; this is the only place that reaches
// the ledger (./ledger.ts) and the queue (./queue.ts), and the rows that show a prompt until its conversation does.
//
// What a caller must know: `answer` is called once, as soon as it is known how it went. A prompt the host has
// already, or that only waits in the queue, is answered before the call returns. The promise is the work itself,
// which may go on long after the answer.
import type { Clock } from '@gjetr/protocol';
import type { AgentPage, AgentReceipt } from '@gjetr/protocol/v3';
import type { HerdrState } from '@gjetr/herdr';
import type { AppServer } from '@gjetr/codex';
import { WIRE_LIMITS, type PromptRow } from '@gjetr/conversation';
import { codexCommand } from '@gjetr/plugin/commands';
import { PromptHeldBack, PromptUnconfirmed } from '@gjetr/plugin/queue';
import { refused, type Outcome, type Receipt, type Refused } from './agent.ts';
import type { Ended } from './ended.ts';
import type { HeldSessions, Session } from './held.ts';
import { promptHash, RESTARTED, SendLedger, type LedgerEntry, type Outgoing } from './ledger.ts';
import { FirstUnconfirmed, untilListening, type ManagedCodex } from './managed.ts';
import { HostQueues, type AgentStatus, type QueueAction } from './queue.ts';
import { EMPTY_MARK, isPrompt, timeMark } from './since.ts';
import type { FirstMessages, StartNotes } from './start.ts';
import { draftOf, queueAgent, type Source, type Target } from './target.ts';

/** How long a row that was sent waits for the conversation to show it. */
export const ROW_LAND_MS = 20_000;
/** What the row of a prompt that never showed up says. */
const ASTRAY = 'Sent, but it has not shown up in the conversation.';
/** The same words to the same agent within this long are one prompt, unless a turn ended between (`sendTo`). */
export const REPEAT_MS = 10 * 60_000;
/** And for this long whatever has ended: a client that repeats a call does so within it, and a short turn is over by then. */
export const REPEAT_LEAST_MS = 60_000;
/** The longest a client that may ask again waits for its answer: then it is told what is known, and the send goes on. */
export const SEND_ANSWER_MS = 20_000;
/** How long `onItsWay` tells of a prompt the conversation does not show. */
const MESSAGE_SHOWN_MS = 60 * 60_000;

/** A prompt as its client gives it, and who that is. */
export interface Prompt {
	promptId: string;
	text: string;
	by: string;
}
/** `now` starts a turn, `steer` joins the one that runs, `queue` waits until the agent is at rest. */
export type When = 'now' | 'steer' | 'queue';

export interface Prompts {
	/** Sends what a user wrote in the session: always, also words sent before. Only the same promptId is the same prompt. */
	send(s: Session, p: Prompt, when: When, answer: (r: Outcome) => void): Promise<void>;
	/**
	 * Sends to the agent whose session is `tg`, asked for at `addr`, for a client that may ask again: the same words
	 * to the same agent lately are one prompt, unless `allowRepeat`. Answered within SEND_ANSWER_MS.
	 */
	sendTo(tg: Source, addr: string, p: Prompt, how: { when: When; allowRepeat?: boolean | undefined }, answer: (r: AgentReceipt | Refused) => void): Promise<void>;
	/** What a user does with a row, whether the queue holds it or it was sent and not confirmed. */
	act(s: Session, promptId: string, action: QueueAction, answer: (r: Outcome) => void): Promise<void>;
	/** What became of a prompt. */
	receipt(promptId: string, answer: (r: AgentReceipt | Refused) => void): Promise<void>;
	/** The rows a session shows: those sent from here, the queue's, and what the agent itself holds. */
	rows(s: Session): PromptRow[];
	/** The prompts on their way to a session, oldest first, for a client that has only the wire's receipts. */
	onItsWay(s: Session): AgentPage['messages'];
	/** How many wait in the queue of the terminal's agent. */
	waiting(tg: Target): number;
	/** Takes away the rows that the conversation shows by now. */
	land(s: Session): void;
	/** The agent moves on from `from`: the rows go along to its next session, opened by `next` when there are any. */
	move(from: Session, next: () => Session): void;
	/** What ./start.ts asks of a start's first message, and where it notes its starts. */
	readonly firstMessages: FirstMessages;
	readonly startNotes: StartNotes;
	/** What the queue's file holds goes on from here, with nobody connected. Call it once the sessions can be asked. */
	restore(): void;
	close(): void;
}

export interface PromptsDeps {
	sessions: HeldSessions;
	herdr: HerdrState;
	ended: Pick<Ended, 'has'>;
	managed: Pick<ManagedCodex, 'first'>;
	connectCodex: (sock: string) => Promise<AppServer>;
	clock: Clock;
	/** For clientUserMessageId `gjetr:<hostId>:<promptId>`. */
	hostId: string;
	/** Where the two files are. Left out, there is no queue, and what was sent is remembered only until the host stops. */
	dir?: string | undefined;
	/** How long a queued prompt handed over waits for its turn to start before the next may go (the plugin's default when left out). */
	turnGraceMs?: number | undefined;
	/** An agent's queue changed. */
	queueChanged(): void;
	log: (level: 'info' | 'warn', msg: string) => void;
}

const OK: Outcome = { ok: true };
const ID_USED = refused('prompt-id-used', 'This promptId was used for another prompt or another session.');

/** What a prompt is remembered under: its agent, whatever session it is in. CoS's own thread has no queue, but its prompts are remembered too. */
const agentOf = (tg: Source): string => queueAgent(tg) ?? tg.key;
const samePrompt = (e: LedgerEntry, agent: string, text: string): boolean => e.agent === agent && e.hash === promptHash(text);
/** Whether the agent has it, or may. */
const typed = (e: LedgerEntry): boolean => e.state === 'sending' || e.state === 'sent' || e.state === 'unconfirmed';

/**
 * The same words sent more than once are as many prompts, and one of them seen may be any one's: `may` has the
 * places in the conversation each can be, oldest first. Only one that what is seen cannot do without has landed.
 */
function surelyLanded(may: ReadonlyMap<LedgerEntry, readonly string[]>, settled: readonly string[]): Map<LedgerEntry, string> {
	/** A place for as many of these as there are, each its own: the oldest takes the first. */
	const seats = (these: LedgerEntry[]): Map<LedgerEntry, string> => {
		const taken = new Set(settled);
		const out = new Map<LedgerEntry, string>();
		for (const x of these) {
			const key = may.get(x)!.find((k) => !taken.has(k));
			if (key === undefined) continue;
			taken.add(key);
			out.set(x, key);
		}
		return out;
	};
	const open = [...may.keys()];
	const all = seats(open).size;
	return seats(open.filter((x) => seats(open.filter((y) => y !== x)).size < all));
}

export function createPrompts(d: PromptsDeps): Prompts {
	const { sessions, clock } = d;
	const ledger = new SendLedger({ clock, log: d.log, ...(d.dir !== undefined ? { dir: d.dir } : {}) });
	const now = (): string => new Date(clock.now()).toISOString();
	/** The id a prompt goes to the agent with (clientUserMessageId): this host's, so its place in the conversation is known. */
	const clientIdOf = (promptId: string): string => `gjetr:${d.hostId}:${promptId}`;

	// ---------- the queue (ADR-0010) ----------

	function statusOf(agent: string): AgentStatus {
		const tg = sessions.targetOfAgent(agent);
		if (!tg) return 'unknown';
		// A managed Codex with no thread yet: its first prompt starts one.
		if (tg.via === 'draft') return 'idle';
		if (tg.via === 'transcript') {
			const st = d.herdr.terminal(tg.addr)?.status?.state;
			// Its own turn is over: what it left running holds no prompt back.
			if (st === 'working' && sessions.at(tg)?.conv?.resting) return 'idle';
			return st === 'working' || st === 'idle' || st === 'done' || st === 'blocked' ? st : 'unknown';
		}
		const conv = sessions.at(tg)?.conv;
		if (!conv?.loaded) return 'unknown';
		if (conv.card(false)) return 'blocked';
		return conv.working ? 'working' : 'idle';
	}

	const queue = d.dir === undefined ? null : new HostQueues({
		dir: d.dir,
		clock,
		log: d.log,
		...(d.turnGraceMs !== undefined ? { turnGraceMs: d.turnGraceMs } : {}),
		status: statusOf,
		// While its queue holds rows an agent's session stays read, so the queue hears the turn end with no device connected.
		hold: (agent) => sessions.stay(agent, () => queue!.poke(agent)),
		async send(agent, { promptId, text, by = 'queue' }, options) {
			const tg = sessions.targetOfAgent(agent);
			if (!tg) throw new Error('The agent is not running.');
			await sessions.use(tg, async (s) => {
				await sessions.ready(s);
				// A held row starts a turn of its own; Send now joins the running one.
				const r = await deliver(s, { promptId, text, by }, options.held ? 'now' : atOnce(s));
				if (r.state === 'sent') return;
				// Not sent, or not known to be: the queue keeps the row and says which.
				if (r.state === 'unconfirmed') {
					dropRow(s.now, promptId);
					throw new PromptUnconfirmed('The agent has not confirmed it got this prompt.', promptId);
				}
				if (options.held && (r.code === 'busy' || r.code === 'blocked')) throw new PromptHeldBack(r.error ?? 'The agent is not ready.');
				throw new Error(r.error ?? 'Not sent.');
			});
		},
		delivered(agent, { promptId }) {
			const s = sessions.at(sessions.targetOfAgent(agent));
			return !!s && landed(s, promptId);
		},
		changed(agent) {
			for (const s of sessions.all()) if (queueAgent(s.target) === agent) sessions.schedule(s);
			d.queueChanged();
		},
	});

	/** Puts a prompt in its agent's queue, which sends it at once when the agent is at rest. */
	function hold(s: Session, agent: string, { promptId, text, by }: Prompt, once: boolean): void {
		ledger.hold({ promptId, agent, addr: s.target.addr, text }, once, () => {
			queue!.add(agent, promptId, text, by);
			sessions.schedule(s);
		});
	}

	/** Those said to be queued that the queue does not have were taken out of it. */
	const settleQueued = (): void => ledger.settleQueued((e) => !!queue?.has(e.agent, e.promptId));

	// ---------- the rows of what was sent from here (4.4) ----------

	/** By session: the prompts its conversation does not show yet. */
	const sentRows = new WeakMap<Session, readonly PromptRow[]>();
	/** By promptId: the end of a sent row's time to land. */
	const landing = new Map<string, () => void>();
	const rowsIn = (s: Session): readonly PromptRow[] => sentRows.get(s) ?? [];

	const endWait = (promptId: string): void => {
		landing.get(promptId)?.();
		landing.delete(promptId);
	};

	function addRow(s: Session, { promptId, text, by }: Prompt): void {
		const omitted = text.length - WIRE_LIMITS.text;
		const row: PromptRow = { promptId, text: text.slice(0, WIRE_LIMITS.text), ...(omitted > 0 ? { cut: { omitted } } : {}), state: 'sending', by, at: now() };
		sentRows.set(s, [...rowsIn(s).filter((r) => r.promptId !== promptId), row]);
		endWait(promptId);
		sessions.schedule(s);
	}

	function settleRow(s: Session, promptId: string, state: 'sent' | 'unconfirmed'): void {
		sentRows.set(s, rowsIn(s).map((r) => (r.promptId === promptId ? { ...r, state } : r)));
		endWait(promptId);
		// Not landed in time: the row stays and says so, unless the agent is known to have it, or shows no such prompt.
		if (state === 'sent') landing.set(promptId, clock.after(ROW_LAND_MS, () => {
			landing.delete(promptId);
			if (!sessions.holds(s) || !rowsIn(s).some((r) => r.promptId === promptId)) return;
			if (!astray(s, promptId)) return dropRow(s, promptId);
			sentRows.set(s, rowsIn(s).map((r) => (r.promptId === promptId ? { ...r, state: 'unconfirmed' as const, error: ASTRAY } : r)));
			sessions.schedule(s);
		}));
		sessions.schedule(s);
	}

	/** Whether a prompt that went should be in the conversation by now and is not: not one the agent still queues, or a command, which may show as none. */
	function astray(s: Session, promptId: string): boolean {
		const e = ledger.get(promptId);
		if (!e || !s.conv?.loaded || s.conv.problem || /^\s*[/!$]/.test(e.text) || landed(s, promptId)) return false;
		return !s.conv.inAgent.some((q) => isPrompt(q.text, e));
	}

	function dropRow(s: Session, promptId: string): void {
		sentRows.set(s, rowsIn(s).filter((r) => r.promptId !== promptId));
		endWait(promptId);
		sessions.schedule(s);
	}

	function land(s: Session): void {
		if (!s.conv) return;
		const there = rowsIn(s).filter((r) => r.state !== 'sending' && landed(s, r.promptId));
		if (!there.length) return;
		sentRows.set(s, rowsIn(s).filter((r) => !there.includes(r)));
		for (const r of there) endWait(r.promptId);
	}

	function move(from: Session, next: () => Session): void {
		if (!rowsIn(from).length) return;
		const to = next();
		const there = rowsIn(to);
		const moved = rowsIn(from).filter((r) => !there.some((x) => x.promptId === r.promptId));
		sentRows.set(to, [...there, ...moved]);
		// One already sent has its time to land there. One still being sent is settled by the call that sends it.
		for (const r of moved) if (r.state === 'sent' || r.state === 'unconfirmed') settleRow(to, r.promptId, r.state);
	}

	function rows(s: Session): PromptRow[] {
		const mine = rowsIn(s);
		const agent = queueAgent(s.target);
		// One queue per agent: the same rows in every session of it and on every link.
		const queued = agent && queue ? queue.rows(agent).filter((q) => !mine.some((r) => r.promptId === q.promptId)) : [];
		const inAgent = (s.conv?.inAgent ?? []).map((q, i): PromptRow => ({ promptId: `in-agent:${i}:${q.at}`, text: q.text.slice(0, WIRE_LIMITS.text), state: 'in-agent', at: q.at || now() }));
		return [...mine, ...queued, ...inAgent];
	}

	// ---------- handing over ----------

	/** Send now, whatever the agent does: into the turn that runs, or as one of its own. */
	function atOnce(s: Session): 'now' | 'steer' {
		return (s.conv?.working ?? d.herdr.terminal(s.target.addr)?.status?.state === 'working') ? 'steer' : 'now';
	}

	async function toAgent({ target, conv }: Session, text: string, clientId: string, when: 'now' | 'steer'): Promise<Receipt> {
		if (target.via !== 'draft') return conv!.prompt(text, clientId, when);
		// A managed Codex with no thread yet: its first prompt starts one.
		if (when === 'steer') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		if (codexCommand(text)) return { state: 'refused', code: 'unsupported', error: 'Codex runs its commands once the first message is sent.' };
		const b = target.binding;
		try {
			await d.managed.first(b, text, clientId, b.scope.startsWith('space:') ? b.scope.slice(6) : undefined);
			return { state: 'sent' };
		} catch (e) {
			return { state: e instanceof FirstUnconfirmed ? 'unconfirmed' : 'refused', error: e instanceof Error ? e.message : String(e) };
		}
	}

	/** Hands over a prompt that a row shows, and settles the row in the session the agent is in by then (a draft's first prompt moves it to its thread). */
	async function handOver(s: Session, { promptId, text }: Pick<Prompt, 'promptId' | 'text'>, when: 'now' | 'steer'): Promise<Receipt> {
		const mark = s.target.via === 'draft' ? EMPTY_MARK : (s.conv?.mark() ?? timeMark(clock.now()));
		const r = await ledger.handOver({ promptId, agent: agentOf(s.target), addr: s.target.addr, text }, mark, () => toAgent(s, text, clientIdOf(promptId), when));
		if (r.ran) dropRow(s.now, promptId);
		else if (r.state !== 'refused') settleRow(s.now, promptId, r.state);
		return r;
	}

	/** Hands over a prompt with a row of its own, which goes again when it is refused. */
	async function deliver(s: Session, p: Prompt, when: 'now' | 'steer'): Promise<Receipt> {
		addRow(s, p);
		const r = await handOver(s, p, when);
		if (r.state === 'refused') dropRow(s.now, p.promptId);
		return r;
	}

	const outcomeOf = (r: Receipt): Outcome => (r.state === 'refused' ? refused(r.code ?? 'unavailable', r.error ?? 'Not sent.') : OK);

	// ---------- what is known of a prompt ----------

	/** Whether a promptId given again is a prompt the host has: the agent has it (or may), or its queue does. */
	const had = (e: LedgerEntry): boolean => typed(e) || e.state === 'claimed' || (e.state === 'queued' && !!queue?.has(e.agent, e.promptId));

	/** Whether a prompt is in its agent's conversation, as far as `s` says; once seen there, it stays so. */
	function landed(s: Session | null, promptId: string): boolean {
		const e = ledger.get(promptId);
		if (e?.landed !== undefined) return true;
		const conv = s?.conv;
		if (!e || !conv) return false;
		const same = ledger.of(e.agent).filter((x) => x.hash === e.hash && typed(x)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
		const may = new Map(same.filter((x) => x.landed === undefined).map((x) => [x, conv.landed(clientIdOf(x.promptId), x, x.mark)]));
		for (const [x, key] of surelyLanded(may, same.flatMap((x) => x.landed ?? []))) ledger.land(x, key);
		return ledger.get(promptId)?.landed !== undefined;
	}

	/** What is known of a prompt now. `s`: its agent's session, when it is held. */
	function receiptOf(e: LedgerEntry, s: Session | null): AgentReceipt {
		if (e.state === 'repeat') {
			const first = ledger.get(e.repeatOf!);
			return first ? { ...receiptOf(first, s), promptId: e.promptId, repeatOf: first.promptId } : { promptId: e.promptId, addr: e.addr, at: e.at, state: 'unknown', reason: 'It repeated an earlier prompt that is no longer remembered.', repeatOf: e.repeatOf! };
		}
		const addr = sessions.targetOfAgent(e.agent)?.addr ?? e.addr;
		const say = (state: AgentReceipt['state'], reason?: string, code?: string): AgentReceipt => ({
			promptId: e.promptId, addr, state, at: e.at, ...(e.started !== undefined ? { started: e.started } : {}),
			...(code ? { code } : {}), ...(reason ? { reason: reason.slice(0, 400) } : {}),
		});
		if (landed(s, e.promptId)) return say('landed');
		const row = queue?.rows(e.agent).find((r) => r.promptId === e.promptId);
		if (row?.state === 'queued' || row?.state === 'sending') return say('queued');
		if (row?.state === 'failed' && e.state === 'queued') return say('not-sent', `${row.error ?? 'It could not be sent.'} The host still holds it for the user to send or discard.`, 'unavailable');
		switch (e.state) {
			case 'claimed':
			case 'sending':
				return say('unknown', 'It is still being handed over.');
			case 'sent':
				return d.ended.has(addr) ? say('unknown', 'Its agent ended before the conversation showed it.') : say('handed-over');
			case 'unconfirmed':
				return say('unknown', e.error ?? 'The agent has not confirmed it got it.');
			case 'queued':
				return say('not-sent', 'It was taken out of the queue.', 'removed');
			case 'refused':
				return say('not-sent', e.error ?? 'Not sent.', e.code ?? 'unavailable');
		}
	}

	/** What is known of a prompt sent to `addr`, also when nothing is. */
	function known(promptId: string, addr: string, s: Session | null): AgentReceipt {
		const e = ledger.get(promptId);
		return e ? receiptOf(e, s) : { promptId, addr, state: 'unknown', at: now(), reason: 'It is not known whether it was sent.' };
	}

	// ---------- for a client that may ask again ----------

	/** Waits for `p`, for at most `ms`. */
	function within(p: Promise<void>, ms: number): Promise<void> {
		return new Promise((resolve) => {
			const cancel = clock.after(ms, resolve);
			void p.finally(() => {
				cancel();
				resolve();
			});
		});
	}

	/**
	 * Takes the prompt on and runs `send`, unless the host has it (`again`: or found it to be a repeat, and is not told
	 * to send it all the same). `send` is null when it can no longer be sent.
	 */
	function sendOnce(tg: Source, p: Outgoing, again: boolean, send: ((s: Session, e: LedgerEntry) => Promise<void>) | null, answer: (r: AgentReceipt) => void): Promise<void> {
		return sessions.use(tg, async (s) => {
			const e = ledger.get(p.promptId);
			// On disk before anything is waited for: another like it that comes now finds it.
			if (send && (!e || (!had(e) && (again || e.state !== 'repeat')))) void ledger.claim(p, (taken) => send(s, taken));
			const run = ledger.underWay(p.promptId);
			if (run) await within(run, SEND_ANSWER_MS);
			answer(known(p.promptId, s.now.target.addr, s.now));
			// In use until the prompt has gone, also when the answer could not wait for it.
			await run;
		});
	}

	/** The newest earlier prompt `e` repeats, but for the `done` ones: the same words to the same agent, lately or still in its queue. */
	function twin(e: LedgerEntry, done: ReadonlySet<string>): LedgerEntry | undefined {
		const all = ledger.of(e.agent);
		const older = all.slice(0, all.findIndex((x) => x.promptId === e.promptId));
		return older.reverse().find((x) => !done.has(x.promptId) && x.hash === e.hash && had(x) && (clock.now() - Date.parse(x.at) < REPEAT_MS || !!queue?.has(x.agent, x.promptId)));
	}

	/** Whether `e` is an earlier prompt again; then it is noted as that. */
	async function repeats(s: Session, e: LedgerEntry): Promise<boolean> {
		// Each earlier one is looked at in turn: one still being sent is waited for, and may turn out refused.
		const done = new Set<string>();
		for (let t = twin(e, done); t; t = twin(e, done)) {
			await ledger.underWay(t.promptId);
			if (!had(ledger.get(t.promptId) ?? t)) continue;
			await sessions.ready(s);
			// Only the end of the turn it landed in says that the same words now are meant anew. While it is not
			// known to have landed, another turn's end says nothing of it.
			landed(s.now, t.promptId);
			const then = ledger.get(t.promptId) ?? t;
			const over = then.landed !== undefined && s.now.conv?.endedWith(then.landed, then.mark);
			if (!over || clock.now() - Date.parse(then.at) < REPEAT_LEAST_MS) {
				ledger.repeat(e, then.promptId);
				return true;
			}
			done.add(then.promptId);
		}
		return false;
	}

	/** Sends the prompt `e` was taken on for. The ledger says how it went. */
	async function sendTaken(s: Session, e: LedgerEntry, p: Prompt, when: When): Promise<void> {
		await sessions.ready(s);
		if (!sessions.holds(s.now)) return ledger.refuse(e, 'exited', 'The session ended before it was sent.');
		if (when !== 'queue') return void (await deliver(s.now, p, when));
		if (!queue) return ledger.refuse(e, 'unsupported', 'This host has no queue.');
		const status = statusOf(e.agent);
		// At rest with nothing before it, it goes straight away, and the receipt is the send's own.
		if ((status === 'idle' || status === 'done') && !queue.rows(e.agent).some((r) => r.state === 'queued' || r.state === 'sending')) {
			const r = await deliver(s.now, p, 'now');
			if (r.state !== 'refused' || (r.code !== 'busy' && r.code !== 'blocked')) return;
		}
		hold(s.now, e.agent, p, true);
	}

	return {
		async send(s, p, when, answer) {
			const e = ledger.get(p.promptId);
			if (e && had(e)) {
				if (!samePrompt(e, agentOf(s.target), p.text)) return answer(ID_USED);
				// The same prompt again: the agent has it, or is getting it now, or its queue holds it.
				if (e.error === RESTARTED && !landed(s, p.promptId) && !rows(s).some((r) => r.promptId === p.promptId)) {
					addRow(s, p);
					settleRow(s, p.promptId, 'unconfirmed');
				}
				return answer(OK);
			}
			if (when !== 'queue') return answer(outcomeOf(await deliver(s, p, when)));
			const agent = queueAgent(s.target);
			if (!queue || !agent) return answer(refused('unsupported', 'This session has no queue.'));
			hold(s, agent, p, false);
			answer(OK);
		},

		async sendTo(tg, addr, p, { when, allowRepeat = false }, answer) {
			const agent = agentOf(tg);
			const e = ledger.get(p.promptId);
			if (e && !samePrompt(e, agent, p.text)) return answer(ID_USED);
			await sendOnce(tg, { promptId: p.promptId, agent, addr, text: p.text }, allowRepeat, async (s, taken) => {
				if (allowRepeat || !(await repeats(s, taken))) await sendTaken(s, taken, p, when);
			}, answer);
		},

		async act(s, promptId, action, answer) {
			const agent = queueAgent(s.target);
			if (queue && agent && queue.has(agent, promptId)) {
				const r = await queue.act(agent, promptId, action);
				settleQueued();
				sessions.schedule(s);
				return answer(r);
			}
			const row = rowsIn(s).find((r) => r.promptId === promptId && r.state === 'unconfirmed');
			if (!row) return answer(refused('stale', 'That prompt is no longer waiting.'));
			switch (action) {
				case 'retry':
					// Whether it has arrived since: the row goes when the conversation shows it.
					land(s);
					sessions.schedule(s);
					return answer(OK);
				case 'edit':
				case 'discard':
					dropRow(s, promptId);
					return answer(OK);
				case 'send-now':
				case 'send-anyway':
					// Again, knowing it may arrive twice.
					if (row.cut) return answer(refused('unsupported', 'Too long to send again from here.'));
					return answer(outcomeOf(await handOver(s, row, atOnce(s))));
			}
		},

		async receipt(promptId, answer) {
			const e = ledger.get(promptId);
			if (!e) {
				const start = ledger.start(promptId);
				return answer(start && !start.addr
					? refused('start-unknown', 'It went with a start that may have happened. The same start asked for again finds it.')
					: refused('unknown-prompt', 'No prompt with this id is remembered.'));
			}
			const tell = (s: Session | null): void => answer(receiptOf(ledger.get(promptId) ?? e, s));
			const tg = sessions.targetOfAgent(e.agent);
			if (!tg) return tell(null);
			await sessions.use(tg, async (s) => {
				// Its conversation is read for it, unless what happened is known without.
				const first = e.repeatOf ? ledger.get(e.repeatOf) : e;
				if (first && typed(first) && first.landed === undefined) await sessions.ready(s);
				tell(s.now);
			});
		},

		rows,

		onItsWay(s) {
			const out: AgentPage['messages'] = [];
			const told = new Set<string>();
			for (const e of ledger.of(agentOf(s.target))) {
				told.add(e.promptId);
				if (!had(e)) continue;
				const r = receiptOf(e, s);
				// One the conversation never showed (a slash command it does not write down) is not waited for all day.
				if (r.state === 'landed' || (r.state !== 'queued' && r.state !== 'not-sent' && clock.now() - Date.parse(e.at) > MESSAGE_SHOWN_MS)) continue;
				out.push({ ...r, text: e.text.slice(0, 400) });
			}
			// Rows the ledger does not know: the agent's own, and those it has forgotten.
			for (const r of rows(s)) {
				if (told.has(r.promptId)) continue;
				const state = r.state === 'queued' || r.state === 'sending' ? 'queued' : r.state === 'failed' ? 'not-sent' : r.state === 'unconfirmed' ? 'unknown' : 'handed-over';
				out.push({ promptId: r.promptId, addr: s.target.addr, state, at: r.at, text: r.text.slice(0, 400), ...(r.error ? { reason: r.error.slice(0, 400) } : {}) });
			}
			return out;
		},

		waiting(tg) {
			const agent = queueAgent(tg);
			return agent && queue ? queue.rows(agent).filter((r) => r.state !== 'sending').length : 0;
		},

		land,
		move,

		firstMessages: {
			isAnother(promptId, text) {
				const e = ledger.get(promptId);
				return !!e && (text === undefined || e.hash !== promptHash(text));
			},
			send(b, promptId, text, by) {
				const tg = sessions.targetOfAgent(`codex:${b.bindingId}`) ?? draftOf(b);
				const first = async (s: Session): Promise<void> => {
					await untilListening(d.connectCodex, b.sock, clock);
					await deliver(s.now, { promptId, text, by }, 'now');
				};
				return new Promise((answer, fail) => {
					sendOnce(tg, { promptId, agent: agentOf(tg), addr: b.server, text }, true, tg.via === 'draft' ? first : null, answer).catch(fail);
				});
			},
			went: (addr, promptId, text) => receiptOf(ledger.get(promptId) ?? ledger.sentAtStart({ promptId, agent: addr, addr, text }), null),
			known: (addr, promptId) => known(promptId, addr, null),
		},
		startNotes: ledger,

		restore() {
			queue?.restore();
			settleQueued();
		},
		close() {
			queue?.close();
			for (const cancel of landing.values()) cancel();
		},
	};
}
