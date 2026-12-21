// The agent seam (design 05, 5.3–5.5): what the session module asks of a session's agent, whichever it is.
// Two adapters: a Claude Code session read from its transcript and driven through its terminal in hc
// (ClaudeAgent), and a Codex thread read and driven through its own App Server (CodexAgent). The session
// module holds one per session and never asks which kind it has; what differs by agent lives here.
import type { HerdrTerminal } from '@gjetr/herdr';
import type { Clock } from '@gjetr/protocol';
import { cutText, WIRE_LIMITS, type ConversationState, type PendingRequest, type WaitingAnswer } from '@gjetr/conversation';
import type { Turn3 } from '@gjetr/protocol/v3';
import type { AppServer } from '@gjetr/codex';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import { answerMarkdown, type TextEntry, type Turn as PluginTurn } from '@gjetr/plugin/turns';
import type { CodexRequest } from './codexThread.ts';
import { ThreadConversation, type Changed } from './thread.ts';
import { TranscriptConversation, type OpenTiming } from './transcript.ts';
import { turns3 } from './turns3.ts';
import { UNANSWERED } from './managed.ts';
import { endedWith, isPrompt, markOf, newestEnd, saidSince, type Kept, type Mark } from './since.ts';
import { claudeCard, codexCard, CODEX_MODES, codexReply, DECISION_TEXT, type CodexModels, type CodexSent } from './view.ts';

/** How a prompt went: sent, maybe sent (its answer never came), or not sent with the reason as a wire code. */
export type Receipt = {
	state: 'sent' | 'unconfirmed' | 'refused';
	error?: string;
	code?: string;
	/** hc's word on whether the agent began working on it; absent where hc was not asked or does not know. */
	started?: boolean;
};
export type AnswerResult = { outcome: 'sent' | 'refused' | 'gone' | 'uncertain'; sent?: string; error?: string; code?: string };
export type Outcome = { ok: true } | { ok: false; code: 'unsupported' | 'unavailable'; error: string };
export type SettingName = 'model' | 'effort' | 'mode';

export interface AgentConversation {
	readonly agent: 'claude-code' | 'codex';
	/** The draft the v1 projection and the engine read. */
	readonly state: ConversationState;
	/** The newest turns are read (or there are none to read). */
	readonly loaded: boolean;
	readonly problem: string | null;
	/** A turn runs now: a prompt would steer it. */
	readonly working: boolean;
	/** For the projections, whether the newest turn still runs when the conversation itself does not say (Claude); undefined when it does. */
	readonly runningHint: boolean | undefined;
	/** The turns as protocol 3 carries them; `before` turns come ahead of the held ones. */
	turns3(before: number): Turn3[];
	/** The newest turn's answer as Markdown, what read aloud reads for another agent (`voice.answer`); null when it has none (yet). */
	answerText(): string | null;
	/** Turns before the held ones exist and their number is not known yet. */
	readonly earlierUnknown: boolean;
	/** One more page of earlier turns could be held. */
	readonly hasEarlier: boolean;
	/** Resolves when the source has been read as far back as it is read without asking (at once when it has). */
	settled(): Promise<void>;
	/** Holds one more page of earlier turns, `want` of them where the source pages by count. Resolves when held, or when there are none. */
	earlier(want: number): Promise<void>;
	/** Prompts waiting in the agent's own queue (Claude's), with when each was first seen. */
	readonly inAgent: ReadonlyArray<{ text: string; at: string }>;
	/** The models and efforts a picker offers, once known (Codex). */
	readonly models: CodexModels | undefined;
	/** The card for what the agent waits on now; a pure read. */
	card(voice: boolean): PendingRequest | null;
	/** The tool call the agent waits on, for the projection to mark. */
	readonly waitingCallId: string | undefined;
	/** One answer to the card shown now. `requestId` must still be it; the first answer to a request wins (U120). */
	answer(requestId: string, a: WaitingAnswer, voice: boolean): AnswerResult;
	/** Where the conversation stands now, for `landed`; null while its newest turns are not read. */
	mark(): Mark | null;
	/** When the newest finished turn ended (ISO), where it says so. */
	readonly turnEndedAt: string | undefined;
	/** Whether the turn a prompt landed in (`landed`'s answer, and the mark it was sent at) is known to have ended. */
	endedWith(landed: string, mark: Mark | undefined): boolean;
	/**
	 * The prompt in the conversation that was sent with `clientId`, or null. An agent that keeps no id of ours
	 * is asked for the words instead, among what came after `since`, may be one handed over at `sent.at`, and is
	 * not `taken` by another prompt.
	 */
	landed(clientId: string, sent: Kept & { at: string }, since: Mark | undefined, taken: ReadonlySet<string>): string | null;
	/** Sends a prompt: `now` starts a turn at rest, `steer` joins the one that runs. */
	prompt(text: string, clientId: string, when: 'now' | 'steer'): Promise<Receipt>;
	/** Stops the turn that runs; nothing when none does. `terminal`: the one it was asked from, when a terminal
	 *  was (Claude is stopped in it: two terminals may show one session); Codex stops its thread's turn. */
	interrupt(terminal?: string): Promise<void>;
	setting(setting: SettingName, value: string, scope: 'session' | 'default'): Promise<Outcome>;
	/**
	 * An image the turns name (ADR-0018): its bytes, `unnamed` when no turn names it, null when it could not be
	 * read. Absent when the agent's images cannot be read at all.
	 */
	readImage?(record: string, index: number): Promise<{ mediaType: string; data: string } | 'unnamed' | null>;
	/** Somebody looks, or hc said the terminal changed: read now. */
	look(): void;
	close(): void;
}

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * hc's errors to a `terminal.send` that prove nothing was typed: it says them before it types (hc input.rs,
 * remote.rs). Any other may come after, `unavailable` too: the line to another machine fell during the call, or
 * hc could not save what it had just done. Of those only the ones that say so are sure: a machine never
 * reached, and our own client with no connection to ask on. Words hc changes one day read as not sure.
 */
const BEFORE_TYPING = new Set(['status_mismatch', 'blocked', 'finished', 'not_found', 'invalid_params', 'machine_unknown', 'needs_update', 'unknown_method']);
const NEVER_ASKED = /^(\S+ is unreachable: |still connecting to |\S+ needs a login typed by a person$|herdr-core is not connected$)/;
function nothingTyped(e: unknown): boolean {
	const { kind, hint } = (e ?? {}) as { kind?: unknown; hint?: unknown };
	return (typeof kind === 'string' && BEFORE_TYPING.has(kind)) || (typeof hint === 'string' && hint.startsWith('nothing was typed')) || NEVER_ASKED.test(message(e));
}

// ---------- Claude Code: the transcript, and the terminal through hc ----------

export interface ClaudeAgentOptions {
	source: TranscriptSource;
	empty: () => Promise<boolean>;
	trouble?: { get(): string | null; watch(fn: () => void): () => void };
	path: string;
	clock: Clock;
	changed: Changed;
	opened?: (t: OpenTiming) => void;
	/** The terminal the session runs in now (its status says whether Claude works or waits), and its address. */
	terminal: () => HerdrTerminal | undefined;
	addr: () => string;
	/** hc's requests, for terminal.send and terminal.interrupt. */
	request: Request;
}

export class ClaudeAgent implements AgentConversation {
	readonly agent = 'claude-code';
	readonly models = undefined;
	#o: ClaudeAgentOptions;
	#conv: TranscriptConversation;

	constructor(o: ClaudeAgentOptions) {
		this.#o = o;
		this.#conv = new TranscriptConversation({
			source: o.source, empty: o.empty, path: o.path, clock: o.clock, changed: o.changed,
			...(o.trouble ? { trouble: o.trouble } : {}),
			...(o.opened ? { opened: o.opened } : {}),
		});
	}

	get state(): ConversationState {
		return this.#conv.state;
	}
	get loaded(): boolean {
		return this.#conv.loaded;
	}
	get problem(): string | null {
		return this.#conv.problem;
	}
	get working(): boolean {
		return this.#o.terminal()?.status?.state === 'working';
	}
	get runningHint(): boolean | undefined {
		const st = this.#o.terminal()?.status;
		return st ? st.state === 'working' || st.state === 'blocked' : undefined;
	}
	turns3(before: number): Turn3[] {
		const working = this.runningHint;
		return turns3(this.#conv.pluginTurns, { agent: 'claude-code', before, ...(working !== undefined ? { working } : {}) });
	}
	answerText(): string | null {
		// The plugin's rule, as its play button reads (ADR-0009): every prose block after the last tool call.
		const turn = this.#conv.pluginTurns.at(-1);
		return (turn && answerMarkdown(turn)) || null;
	}
	get earlierUnknown(): boolean {
		return this.#conv.earlierUnknown;
	}
	get hasEarlier(): boolean {
		return this.#conv.state.earlierIds.length > 0;
	}
	settled(): Promise<void> {
		return this.#conv.settled();
	}
	earlier(): Promise<void> {
		return this.#conv.more();
	}
	get inAgent(): ReadonlyArray<{ text: string; at: string }> {
		return this.#conv.inAgent;
	}
	card(voice: boolean): PendingRequest | null {
		const t = this.#o.terminal();
		return t ? claudeCard(this.#conv.state, t, voice) : null;
	}
	get waitingCallId(): string | undefined {
		const id = this.card(false)?.id;
		return id && !id.startsWith('hc:') ? id : undefined;
	}
	answer(requestId: string): AnswerResult {
		if (this.card(false)?.id !== requestId) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		return { outcome: 'refused', code: 'unsupported', error: 'Answering this request from here comes later. Answer in the terminal.' };
	}
	mark(): Mark | null {
		return this.loaded ? markOf(this.#conv.pluginTurns, this.runningHint ?? false) : null;
	}
	get turnEndedAt(): string | undefined {
		return newestEnd(this.#conv.pluginTurns, this.runningHint ?? false);
	}
	endedWith(landed: string, mark: Mark | undefined): boolean {
		const t = this.#o.terminal();
		const resting = t?.status?.state === 'idle' || t?.status?.state === 'done';
		return endedWith(this.#conv.pluginTurns, landed, mark, resting ? t.statusMs : null);
	}
	landed(_clientId: string, sent: Kept & { at: string }, since: Mark | undefined, taken: ReadonlySet<string>): string | null {
		if (!since) return null;
		return saidSince(this.#conv.pluginTurns, since, sent.at).find((p) => !taken.has(p.key) && isPrompt(p.text, sent))?.key ?? null;
	}
	async prompt(text: string, _clientId: string, when: 'now' | 'steer'): Promise<Receipt> {
		const st = this.#o.terminal()?.status?.state;
		if (st === 'blocked') return { state: 'refused', code: 'blocked', error: 'The agent is waiting on an answer.' };
		if (when === 'now' && st === 'working') return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
		if (when === 'steer' && st !== 'working') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		try {
			const r = await this.#o.request<{ started?: unknown } | null>('terminal.send', { terminal: this.#o.addr(), text, ...(when === 'now' && st === 'idle' ? { if: 'idle' } : {}) });
			return { state: 'sent', ...(typeof r?.started === 'boolean' ? { started: r.started } : {}) };
		} catch (e) {
			const error = message(e);
			const kind = (e as { kind?: unknown } | null)?.kind;
			if (!nothingTyped(e)) return { state: 'unconfirmed', error };
			// The agent started working, or asked something, between the look at its status and the send: nothing was typed.
			if (kind === 'status_mismatch') return { state: 'refused', code: 'busy', error };
			if (kind === 'blocked') return { state: 'refused', code: 'blocked', error };
			return { state: 'refused', error };
		}
	}
	async interrupt(terminal?: string): Promise<void> {
		await this.#o.request('terminal.interrupt', { terminal: terminal ?? this.#o.addr() });
	}
	async setting(): Promise<Outcome> {
		return { ok: false, code: 'unsupported', error: 'Not changeable from here yet' };
	}
	async readImage(record: string, index: number): Promise<{ mediaType: string; data: string } | 'unnamed' | null> {
		const named = this.#conv.pluginTurns.some((turn) => turn.entries.some((e) => e.kind === 'image' && e.record === record && e.index === index));
		if (!named) return 'unnamed';
		try {
			return await this.#conv.readImage(record, index);
		} catch {
			return null;
		}
	}
	look(): void {
		this.#conv.poke();
	}
	close(): void {
		this.#conv.close();
	}
}

// ---------- Codex: the thread through its App Server ----------

/**
 * Codex's answer of a turn: its last final text, or its last text, as the wire carries it (cut at the wire's
 * text limit). Codex says which text is final, and the plugin's rule (every text after the last tool call)
 * would add commentary written after the last call; which is right is not settled, so Codex keeps this rule.
 */
export function lastFinalText(turn: PluginTurn | undefined): string | null {
	const texts = (turn?.entries ?? []).filter((e): e is TextEntry => e.kind === 'text' && e.text.trim() !== '');
	const answer = [...texts].reverse().find((e) => e.phase === 'final') ?? texts.at(-1);
	return answer ? cutText(answer.text, WIRE_LIMITS.text).text.trim() || null : null;
}

export interface CodexAgentOptions {
	sock: string;
	threadId: string;
	gen: number;
	clock: Clock;
	connect: (sock: string) => Promise<AppServer>;
	changed: Changed;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/**
	 * The managed binding the thread runs under: its requests are ours to answer, with card ids under it.
	 * Left out for CoS's own thread (05 §10), lent by CoS: shown, never answered, no model picker.
	 */
	bindingId?: string;
}

/** How long the model list waits for the thread's server to connect. */
const MODELS_WAIT_MS = 5000;

export class CodexAgent implements AgentConversation {
	readonly agent = 'codex';
	readonly runningHint = undefined;
	readonly inAgent: ReadonlyArray<{ text: string; at: string }> = [];
	#o: CodexAgentOptions;
	#conv: ThreadConversation;
	/** Answers sent, by card id, and the epoch each went on. */
	#sent: CodexSent = new Map();
	/** The first answer to a request wins (U120): card id → the epoch it went on. */
	#claims = new Map<string, number>();
	#models: CodexModels | undefined;
	#closed = false;
	/** Wakes the model list's wait for the server (a change, or the close). */
	#wake: (() => void) | null = null;

	constructor(o: CodexAgentOptions) {
		this.#o = o;
		this.#conv = new ThreadConversation({
			sock: o.sock, threadId: o.threadId, gen: o.gen, clock: o.clock, connect: o.connect, ...(o.log ? { log: o.log } : {}),
			...(o.bindingId === undefined ? { borrowed: true } : {}),
			changed: (c) => {
				this.#reopen();
				this.#wake?.();
				o.changed(c);
			},
		});
		if (o.bindingId !== undefined) void this.#loadModels();
	}

	get state(): ConversationState {
		return this.#conv.state;
	}
	get loaded(): boolean {
		return this.#conv.loaded;
	}
	get problem(): string | null {
		return this.#conv.problem;
	}
	get working(): boolean {
		return this.#conv.state.turns.at(-1)?.live ?? false;
	}
	turns3(before: number): Turn3[] {
		return turns3(this.#conv.thread.thread.turns, { agent: 'codex', before, promptImages: (id) => this.#conv.thread.promptImages(id) });
	}
	answerText(): string | null {
		return lastFinalText(this.#conv.thread.thread.turns.at(-1));
	}
	get earlierUnknown(): boolean {
		return this.#conv.thread.moreBefore !== null;
	}
	get hasEarlier(): boolean {
		return this.#conv.thread.moreBefore !== null;
	}
	settled(): Promise<void> {
		return Promise.resolve();
	}
	earlier(want: number): Promise<void> {
		return this.#conv.loadEarlier(Math.min(50, want));
	}
	get models(): CodexModels | undefined {
		return this.#models;
	}

	#pending(voice: boolean): { card: PendingRequest; request: CodexRequest } | null {
		if (this.#o.bindingId === undefined) return null;
		return codexCard(this.#conv.thread, this.#o.bindingId, voice, this.#sent);
	}

	/**
	 * Codex replays only unanswered requests: the same id on a newer epoch means our answer never landed, so
	 * its claim and sent mark go and the card is open again. Checked on every change, where epochs change.
	 */
	#reopen(): void {
		const p = this.#pending(false);
		const sent = p ? this.#sent.get(p.card.id) : undefined;
		if (p && sent && sent.epoch !== p.request.epoch) {
			this.#sent.delete(p.card.id);
			this.#claims.delete(p.card.id);
		}
	}

	card(voice: boolean): PendingRequest | null {
		return this.#pending(voice)?.card ?? null;
	}

	get waitingCallId(): string | undefined {
		const p = this.#pending(false);
		if (!p) return undefined;
		if (p.request.itemId) return p.request.itemId;
		return p.card.kind !== 'codex-command' && !p.card.id.startsWith('hc:') ? p.card.id : undefined;
	}

	answer(requestId: string, a: WaitingAnswer, voice: boolean): AnswerResult {
		const p = this.#pending(voice);
		if (!p || p.card.id !== requestId) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		if (p.card.kind !== 'codex-command') return { outcome: 'refused', code: 'unsupported', error: 'Answering this request from here comes later. Answer in the terminal.' };
		if (a.t !== 'codex') return { outcome: 'refused', code: 'unsupported', error: 'Wrong kind of answer for a Codex command.' };
		if (!p.card.decisions.includes(a.decision)) return { outcome: 'refused', code: 'unsupported', error: `Codex does not offer ${a.decision} here.` };
		if (p.card.state !== 'open' || this.#claims.has(requestId)) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		const reply = codexReply(p.request, a.decision);
		if (!reply) return { outcome: 'refused', code: 'unsupported', error: `Codex does not offer ${a.decision} here.` };
		// Claimed only once the answer really went out; a link that is down leaves the request open.
		if (!this.#conv.reply(p.request, reply)) return { outcome: 'refused', code: 'unavailable', error: 'The link to Codex is down. The answer was not sent; try again.' };
		this.#claims.set(requestId, p.request.epoch);
		this.#sent.set(requestId, { state: 'sent', epoch: p.request.epoch });
		return { outcome: 'sent', sent: DECISION_TEXT[a.decision] };
	}

	mark(): Mark | null {
		return this.loaded ? markOf(this.#conv.thread.thread.turns, this.working) : null;
	}
	get turnEndedAt(): string | undefined {
		return newestEnd(this.#conv.thread.thread.turns, this.working);
	}
	endedWith(clientId: string): boolean {
		const turn = this.#conv.thread.landed.get(clientId);
		return turn !== undefined && endedWith(this.#conv.thread.thread.turns, turn, undefined);
	}
	landed(clientId: string): string | null {
		return this.#conv.thread.landed.has(clientId) ? clientId : null;
	}

	async prompt(text: string, clientId: string, when: 'now' | 'steer'): Promise<Receipt> {
		const live = this.#conv.state.turns.at(-1);
		const input = [{ type: 'text', text, text_elements: [] }];
		if (when === 'now') {
			if (live?.live) return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
			try {
				await this.#conv.request('turn/start', { input, clientUserMessageId: clientId }, 30_000);
				return { state: 'sent' };
			} catch (e) {
				return UNANSWERED.test(String(e)) ? { state: 'unconfirmed' } : { state: 'refused', error: message(e) };
			}
		}
		if (!live?.live) return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		try {
			await this.#conv.request('turn/steer', { expectedTurnId: live.id, input, clientUserMessageId: clientId }, 30_000);
			return { state: 'sent' };
		} catch (e) {
			if (UNANSWERED.test(String(e))) return { state: 'unconfirmed' };
			return { state: 'refused', ...(/no active turn/i.test(String(e)) ? { code: 'not-working' } : {}), error: message(e) };
		}
	}

	async interrupt(): Promise<void> {
		const live = this.#conv.state.turns.at(-1);
		if (!live?.live) return;
		await this.#conv.request('turn/interrupt', { turnId: live.id }).catch((e: unknown) => {
			if (!/no active turn/i.test(String(e))) throw e;
		});
	}

	async setting(setting: SettingName, value: string, scope: 'session' | 'default'): Promise<Outcome> {
		if (scope === 'default') return { ok: false, code: 'unsupported', error: 'Only for this session for now.' };
		if (setting === 'mode' && !CODEX_MODES[value]) return { ok: false, code: 'unsupported', error: `Ukjent modus ${value}.` };
		const params: Record<string, unknown> = setting === 'model' ? { model: value } : setting === 'effort' ? { effort: value } : { ...CODEX_MODES[value]!.settings };
		try {
			await this.#conv.request('thread/settings/update', params);
			return { ok: true };
		} catch (e) {
			return { ok: false, code: 'unavailable', error: message(e) };
		}
	}

	look(): void {}

	close(): void {
		this.#closed = true;
		this.#conv.close();
		this.#wake?.();
	}

	/** The model picker's options: asked once the server is connected, which is waited for up to MODELS_WAIT_MS. */
	async #loadModels(): Promise<void> {
		const end = this.#o.clock.now() + MODELS_WAIT_MS;
		while (!this.#conv.connected && !this.#closed && this.#o.clock.now() < end) {
			await new Promise<void>((resolve) => {
				let cancel = (): void => {};
				const fire = (): void => {
					if (this.#wake !== fire) return;
					this.#wake = null;
					cancel();
					resolve();
				};
				this.#wake = fire;
				cancel = this.#o.clock.after(500, fire);
			});
		}
		if (this.#closed) return;
		try {
			const r = await this.#conv.request<{ data?: Array<{ id?: string; model?: string; displayName?: string; supportedReasoningEfforts?: Array<{ reasoningEffort?: string } | string> }> }>('model/list', {});
			this.#models = {
				models: (r?.data ?? []).map((m) => ({
					id: String(m.model ?? m.id ?? ''),
					label: String(m.displayName ?? m.model ?? m.id ?? ''),
					efforts: (m.supportedReasoningEfforts ?? []).map((e) => (typeof e === 'string' ? e : String(e.reasoningEffort ?? ''))).filter(Boolean),
				})).filter((m) => m.id),
			};
			if (!this.#closed) this.#o.changed({ type: 'facts' });
		} catch {
			/* the picker stays without options */
		}
	}
}
