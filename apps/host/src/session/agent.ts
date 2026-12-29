// The agent seam (design 05, 5.3–5.5): what the session module asks of a session's agent, whichever it is.
// Two adapters: a Claude Code session read from its transcript and driven through its terminal in hc
// (ClaudeAgent), and a Codex thread read and driven through its own App Server (CodexAgent). The session
// module holds one per session and never asks which kind it has; what differs by agent lives here.
import type { HerdrTerminal } from '@gjetr/herdr';
import type { Clock } from '@gjetr/protocol';
import type { PendingRequest, WaitingAnswer } from '@gjetr/conversation';
import type { Turn3 } from '@gjetr/protocol/v3';
import type { AppServer } from '@gjetr/codex';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import { answerMarkdown, type Turn as PluginTurn } from '@gjetr/plugin/turns';
import { codexCommand, type CatalogEntry, type CommandCatalogSource } from '@gjetr/plugin/commands';
import { answerLine, lastFinalText } from './answer.ts';
import { ClaudeSettings, type ClaudeSettingsOptions } from './claudeSettings.ts';
import { codexCall, codexCommands, codexInput } from './commands.ts';
import type { CodexRequest } from './codexThread.ts';
import type { Facts } from './facts.ts';
import { ThreadConversation, type Changed } from './thread.ts';
import { TranscriptConversation, type OpenTiming } from './transcript.ts';
import { turns3 } from './turns3.ts';
import { nothingTyped } from './hcErrors.ts';
import { UNANSWERED } from './managed.ts';
import { endedWith, isPrompt, markOf, newestEnd, saidSince, type Kept, type Mark } from './since.ts';
import { claudeCard, codexCard, CODEX_MODES, codexReply, DECISION_TEXT, switchAsks, type CodexModels, type CodexSent } from './view.ts';

/** How a prompt went: sent, maybe sent (its answer never came), or not sent with the reason as a wire code. */
export type Receipt = {
	state: 'sent' | 'unconfirmed' | 'refused';
	error?: string;
	code?: string;
	/** hc's word on whether the agent began working on it; absent where hc was not asked or does not know. */
	started?: boolean;
	/** It was a command of the agent's own, and is done or under way: the conversation will not show it as a prompt. */
	ran?: true;
};
export type AnswerResult = { outcome: 'sent' | 'refused' | 'gone' | 'uncertain'; sent?: string; error?: string; code?: string };
/** Why something was not done, as the wire says it. */
export type Refused = { ok: false; code: string; error: string };
export const refused = (code: string, error: string): Refused => ({ ok: false, code, error });
export type Outcome = { ok: true } | Refused;
export type SettingName = 'model' | 'effort' | 'mode';

/**
 * A session's agent conversation: what was said (the turns, the facts, the last answer), where it stands (a turn
 * that runs, the card it waits on, what a prompt became), and what can be done to it. How an agent is read, and
 * that it is read piece by piece, stays inside but for this: until `loaded` there are no turns yet, and the
 * turns before the held ones are asked for a page at a time.
 */
export interface AgentConversation {
	readonly agent: 'claude-code' | 'codex';
	/** The newest turns are held (or there are none). */
	readonly loaded: boolean;
	/** Why nothing new can be said now, in words; null when nothing is wrong. */
	readonly problem: string | null;
	/** Its title, folder, model, mode, context and the like, as the agent says them. */
	readonly facts: Facts;
	/** What the agent said that no turn shows, counted by its type. */
	readonly raw: Record<string, number>;
	/** The turns held, oldest first, as protocol 3 carries them: numbered, and live while they run. */
	turns(): Turn3[];
	/** How many turns come before the held ones; `unknown` while they are not counted. */
	readonly earlier: number | 'unknown';
	/** One more page of earlier turns could be held. */
	readonly hasEarlier: boolean;
	/** Holds one more page of earlier turns, about `want` of them. Resolves when held, or when there are none. */
	loadEarlier(want: number): Promise<void>;
	/** Resolves when the earlier turns are counted, where that happens without asking (at once when it has, or cannot). */
	settled(): Promise<void>;
	/** The agent works on the newest turn now: a prompt would steer it. (Claude is not while it waits on a card, though the turn is live.) */
	readonly working: boolean;
	/** The newest turn's answer as Markdown, what read aloud reads for another agent (`voice.answer`); null when it has none (yet). */
	answerText(): string | null;
	/** The newest turn's answer in one line, for a done notification; null when it has none (yet). */
	answerLine(): string | null;
	/** Prompts waiting in the agent's own queue (Claude's), with when each was first seen. */
	readonly inAgent: ReadonlyArray<{ text: string; at: string }>;
	/** The models and efforts a picker offers, once known (Codex). */
	readonly models: CodexModels | undefined;
	/** The card for what the agent waits on now; a pure read. */
	card(voice: boolean): PendingRequest | null;
	/** One answer to the card shown now. `requestId` must still be it; the first answer to a request wins (U120). */
	answer(requestId: string, a: WaitingAnswer, voice: boolean): AnswerResult;
	/** Where the conversation stands now, for `landed`; null until `loaded`. */
	mark(): Mark | null;
	/** When the newest finished turn ended (ISO), where it says so. */
	readonly turnEndedAt: string | undefined;
	/** Whether the turn a prompt landed in (`landed`'s answer, and the mark it was sent at) is known to have ended. */
	endedWith(landed: string, mark: Mark | undefined): boolean;
	/**
	 * The prompts in the conversation that the one sent with `clientId` may be, oldest first, each by a name that
	 * stays its own. An agent that keeps no id of ours is asked for the words instead, among what came after
	 * `since` and may have been handed over at `sent.at`: then the same words sent twice may be either.
	 */
	landed(clientId: string, sent: Kept & { at: string }, since: Mark | undefined): string[];
	/** Sends a prompt: `now` starts a turn at rest, `steer` joins the one that runs. */
	prompt(text: string, clientId: string, when: 'now' | 'steer'): Promise<Receipt>;
	/** Stops the turn that runs; nothing when none does. `terminal`: the one it was asked from, when a terminal
	 *  was (Claude is stopped in it: two terminals may show one session); Codex stops its thread's turn. */
	interrupt(terminal?: string): Promise<void>;
	setting(setting: SettingName, value: string, scope: 'session' | 'default'): Promise<Outcome>;
	/** The commands and skills the agent takes in `cwd` (#45). */
	commands(cwd: string): Promise<readonly CatalogEntry[]>;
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
	/** hc's requests, for what is typed, pressed and read in the terminal. */
	request: Request;
	/** Whether the session still runs in that terminal. */
	here: () => boolean;
	/** Where its commands and skills are read. */
	commands: CommandCatalogSource;
	/** What changing its settings needs of hc beyond `request` (./claudeSettings.ts). */
	styledScreen?: ClaudeSettingsOptions['styledScreen'];
	sendCommand?: ClaudeSettingsOptions['sendCommand'];
}

export class ClaudeAgent implements AgentConversation {
	readonly agent = 'claude-code';
	readonly models = undefined;
	#o: ClaudeAgentOptions;
	#conv: TranscriptConversation;
	#settings: ClaudeSettings;

	constructor(o: ClaudeAgentOptions) {
		this.#o = o;
		this.#settings = new ClaudeSettings({ request: o.request, clock: o.clock, addr: o.addr, here: o.here, styledScreen: o.styledScreen, sendCommand: o.sendCommand, changed: () => o.changed({ type: 'facts' }) });
		// A transcript held in memory is delivered while the conversation is still being made.
		let made = false;
		this.#conv = new TranscriptConversation({
			source: o.source, empty: o.empty, path: o.path, clock: o.clock,
			changed: (c) => {
				o.changed(c);
				if (made && c.type !== 'facts') this.#readStart();
			},
			...(o.trouble ? { trouble: o.trouble } : {}),
			...(o.opened ? { opened: o.opened } : {}),
		});
		made = true;
		this.#readStart();
	}

	/**
	 * Before the first reply the transcript says nothing of the model, and after a `/model` not what effort goes
	 * with it: Claude's screen does.
	 */
	#readStart(): void {
		const { model, effort } = this.#conv.info;
		if (!this.loaded || (!model && this.#conv.turns.some((t) => t.entries.some((e) => e.kind === 'text'))) || (model && effort)) return;
		this.#settings.look({ session: this.#o.path, status: this.#o.terminal()?.status?.state, info: this.#conv.info });
	}
	get facts(): Facts {
		return this.#conv.facts(this.#settings.started(this.#o.path));
	}
	get raw(): Record<string, number> {
		return this.#conv.raw;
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
	/** Whether the newest turn still runs: the transcript does not say, hc's status does, when there is one. */
	get #running(): boolean | undefined {
		const st = this.#o.terminal()?.status;
		return st ? st.state === 'working' || st.state === 'blocked' : undefined;
	}
	turns(): Turn3[] {
		const working = this.#running;
		return turns3(this.#conv.turns, { agent: 'claude-code', before: this.#conv.earlierCount, ...(working !== undefined ? { working } : {}) });
	}
	answerText(): string | null {
		// The plugin's rule, as its play button reads (ADR-0009): every prose block after the last tool call.
		const turn = this.#conv.turns.at(-1);
		return (turn && answerMarkdown(turn)) || null;
	}
	answerLine(): string | null {
		return answerLine(this.#conv.turns.at(-1));
	}
	get earlier(): number | 'unknown' {
		return this.#conv.earlierUnknown ? 'unknown' : this.#conv.earlierCount;
	}
	get hasEarlier(): boolean {
		return this.#conv.earlierCount > 0;
	}
	settled(): Promise<void> {
		return this.#conv.settled();
	}
	loadEarlier(): Promise<void> {
		return this.#conv.more();
	}
	get inAgent(): ReadonlyArray<{ text: string; at: string }> {
		return this.#conv.inAgent;
	}
	card(): PendingRequest | null {
		const t = this.#o.terminal();
		return t ? claudeCard(this.#conv.turns, t) : null;
	}
	answer(requestId: string): AnswerResult {
		if (this.card()?.id !== requestId) return { outcome: 'gone', code: 'request-gone', error: 'Already answered' };
		return { outcome: 'refused', code: 'unsupported', error: 'Answering this request from here comes later. Answer in the terminal.' };
	}
	mark(): Mark | null {
		return this.loaded ? markOf(this.#conv.turns, this.#running ?? false) : null;
	}
	get turnEndedAt(): string | undefined {
		return newestEnd(this.#conv.turns, this.#running ?? false);
	}
	endedWith(landed: string, mark: Mark | undefined): boolean {
		const t = this.#o.terminal();
		const resting = t?.status?.state === 'idle' || t?.status?.state === 'done';
		return endedWith(this.#conv.turns, landed, mark, resting ? t.statusMs : null);
	}
	landed(_clientId: string, sent: Kept & { at: string }, since: Mark | undefined): string[] {
		if (!since) return [];
		return saidSince(this.#conv.turns, since, sent.at).filter((p) => isPrompt(p.text, sent)).map((p) => p.key);
	}
	async prompt(text: string, _clientId: string, when: 'now' | 'steer'): Promise<Receipt> {
		// Claude's model or effort picker is open in the terminal: what is typed would answer it.
		const held = await this.#settings.free();
		if (held) return { state: 'refused', ...held };
		const st = this.#o.terminal()?.status?.state;
		if (st === 'blocked') return { state: 'refused', code: 'blocked', error: 'The agent is waiting on an answer.' };
		if (when === 'now' && st === 'working') return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
		if (when === 'steer' && st !== 'working') return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		try {
			const r = await this.#settings.send(() => this.#o.request<{ started?: unknown } | null>('terminal.send', { terminal: this.#o.addr(), text, ...(when === 'now' && st === 'idle' ? { if: 'idle' } : {}) }));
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
	async setting(setting: SettingName, value: string, scope: 'session' | 'default'): Promise<Outcome> {
		// The picker's `confirm` (./view.ts) asked the user where there is a conversation to read again.
		return this.#settings.set(setting, value, scope, switchAsks(this.facts));
	}
	async commands(cwd: string): Promise<readonly CatalogEntry[]> {
		return this.#o.commands.catalog(cwd);
	}
	async readImage(record: string, index: number): Promise<{ mediaType: string; data: string } | 'unnamed' | null> {
		const named = this.#conv.turns.some((turn) => turn.entries.some((e) => e.kind === 'image' && e.record === record && e.index === index));
		if (!named) return 'unnamed';
		try {
			return await this.#conv.readImage(record, index);
		} catch {
			return null;
		}
	}
	look(): void {
		this.#conv.poke();
		this.#readStart();
	}
	close(): void {
		this.#settings.close();
		this.#conv.close();
	}
}

// ---------- Codex: the thread through its App Server ----------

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

const WHILE_WORKING = 'Codex runs this between turns. Wait for the turn to finish.';

/** How long the model list waits for the thread's server to connect. */
const MODELS_WAIT_MS = 5000;

export class CodexAgent implements AgentConversation {
	readonly agent = 'codex';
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

	get facts(): Facts {
		return this.#conv.thread.facts;
	}
	get raw(): Record<string, number> {
		return this.#conv.thread.raw;
	}
	get loaded(): boolean {
		return this.#conv.loaded;
	}
	get problem(): string | null {
		return this.#conv.problem;
	}
	get working(): boolean {
		return this.#live !== undefined;
	}
	/** The newest turn, while it runs: Codex says when a turn ends. */
	get #live(): PluginTurn | undefined {
		const newest = this.#turns.at(-1);
		return newest?.outcome ? undefined : newest;
	}
	get #turns(): readonly PluginTurn[] {
		return this.#conv.thread.thread.turns;
	}
	turns(): Turn3[] {
		// The older turns of a thread are on its server and never counted (`earlier`): the held ones are numbered from 1.
		return turns3(this.#turns, { agent: 'codex', before: 0, promptImages: (id) => this.#conv.thread.promptImages(id) });
	}
	answerText(): string | null {
		return lastFinalText(this.#turns.at(-1));
	}
	answerLine(): string | null {
		return answerLine(this.#turns.at(-1));
	}
	get earlier(): number | 'unknown' {
		return this.hasEarlier ? 'unknown' : 0;
	}
	get hasEarlier(): boolean {
		return this.#conv.thread.moreBefore !== null;
	}
	settled(): Promise<void> {
		return Promise.resolve();
	}
	loadEarlier(want: number): Promise<void> {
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
		return this.loaded ? markOf(this.#turns, this.working) : null;
	}
	get turnEndedAt(): string | undefined {
		return newestEnd(this.#turns, this.working);
	}
	endedWith(clientId: string): boolean {
		const turn = this.#conv.thread.landed.get(clientId);
		return turn !== undefined && endedWith(this.#turns, turn, undefined);
	}
	landed(clientId: string): string[] {
		return this.#conv.thread.landed.has(clientId) ? [clientId] : [];
	}

	async prompt(text: string, clientId: string, when: 'now' | 'steer'): Promise<Receipt> {
		const command = codexCommand(text);
		if (command) return this.#run(command, when);
		const input = await codexInput(text, () => this.commands(this.facts.cwd ?? ''));
		const live = this.#live;
		if (when === 'now') {
			if (live) return { state: 'refused', code: 'busy', error: 'The agent is working. Steer it, or wait.' };
			try {
				await this.#conv.request('turn/start', { input, clientUserMessageId: clientId }, 30_000);
				return { state: 'sent' };
			} catch (e) {
				return UNANSWERED.test(String(e)) ? { state: 'unconfirmed' } : { state: 'refused', error: message(e) };
			}
		}
		if (!live) return { state: 'refused', code: 'not-working', error: 'The agent is not working.' };
		try {
			await this.#conv.request('turn/steer', { expectedTurnId: live.id, input, clientUserMessageId: clientId }, 30_000);
			return { state: 'sent' };
		} catch (e) {
			if (UNANSWERED.test(String(e))) return { state: 'unconfirmed' };
			return { state: 'refused', ...(/no active turn/i.test(String(e)) ? { code: 'not-working' } : {}), error: message(e) };
		}
	}

	/** One of Codex's own commands. All but a new name wait for a turn to end, as in Codex's own composer. */
	async #run(command: NonNullable<ReturnType<typeof codexCommand>>, when: 'now' | 'steer'): Promise<Receipt> {
		if (command.type === 'rename' && !command.name) return { state: 'refused', code: 'unsupported', error: 'Write the name after /rename.' };
		if (command.type !== 'rename' && this.#live) {
			return when === 'now' ? { state: 'refused', code: 'busy', error: WHILE_WORKING } : { state: 'refused', code: 'unsupported', error: WHILE_WORKING };
		}
		const { method, params } = codexCall(command);
		try {
			await this.#conv.request(method, params, 30_000);
			return { state: 'sent', ran: true };
		} catch (e) {
			return UNANSWERED.test(String(e)) ? { state: 'unconfirmed' } : { state: 'refused', error: message(e) };
		}
	}

	async interrupt(): Promise<void> {
		const live = this.#live;
		if (!live) return;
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

	commands(cwd: string): Promise<readonly CatalogEntry[]> {
		return codexCommands((method, params) => this.#conv.request(method, params), cwd);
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
