// The native view against the real host (design 07, F2): a session model the plugin's surface reads, fed by
// the bridge, and the senders it acts through. The surface, the waiting card, the queue's rows and the prompt
// box are the plugin's own; the queue itself runs on the host (ADR-0010), and `HostQueue` is its face here; what is here is the seam: `SessionModelView` over the host's session
// (protocol 3's subscription, hostSession3.ts), and `PromptSender`, `WaitingResponder`, `KeySender` and `SessionSettingsSender` over the bridge.
import type { HostMessage } from '@gjetr/protocol';
import type { PendingRequest as HostRequest, PromptRow } from '@gjetr/conversation';
import type { AgentVocabulary } from '@plugin/agents/format';
import type { ConversationState, SessionInfo, Turn } from '@plugin/native/conversation';
import type { PendingRequest, WaitingAnswer, WaitingResponder } from '@plugin/native/pendingRequest';
import type { PaneQueue, QueuedPrompt } from '@plugin/native/promptQueue';
import type { KeySender, PromptSender, PromptSendOptions } from '@plugin/native/promptSender';
import type { SessionChange, SessionHandleOf, SessionModels, SessionModelView } from '@plugin/native/sessionModel';
import type { BlockKind } from '@plugin/native/sessionWatcher';
import type { SessionSetting, SessionSettingsSender, SettingChoice, SettingQuestion } from '@plugin/native/sessionSettings';
import type { AgentStatus } from '@plugin/herdr/types.gen';
import { BridgeError, type AppMessage, type Attention, type BridgeClient, type SessionPhase } from './bridge';
import { HostSession3, pluginInfo, Turn3Cache, type HostView3 } from './hostSession3';
import type { CommandOutput } from '@plugin/native/backgroundJobs';
import type { SubagentTranscript } from '@plugin/native/subagents';
import { followCommand, followSubagent } from './jobs';
import { agentStatus, hostAnswer, waitingFacts, withPendingInput, type WaitingFacts } from './waiting';
import type { Job3, PageRequest, SessionJob3, SessionPage3 } from '@gjetr/protocol/v3';
import { oncePerFrame, type FrameClock } from '../oncePerFrame';

/** The vocabulary each agent is shown with: the plugin's Claude format and its Codex vocabulary. */
export interface Vocabularies {
	claude: AgentVocabulary;
	codex: AgentVocabulary;
}

/** The words for each way a subscription ends (design 11, 4.2), where the host gave none of its own. */
const END_TEXT: Record<string, { phase: 'closed' | 'failed'; message: string }> = {
	'no-session': { phase: 'closed', message: 'the agent has no session the host can read' },
	exited: { phase: 'closed', message: 'the agent exited' },
	switched: { phase: 'closed', message: 'another agent took over the terminal' },
	host: { phase: 'closed', message: 'the host closed it' },
	'unknown-terminal': { phase: 'failed', message: 'the host does not know this terminal' },
	'too-many': { phase: 'failed', message: 'too many sessions are open on this device' },
	unsupported: { phase: 'failed', message: 'this terminal has no session the app can show' },
};

/**
 * What a subscription's end means for the page: closed when the session went, failed when it could not be
 * shown. The page decides this, not the shell, so every shell says the same; the host's reason wins.
 */
export function endPhase(code: string, hostMessage?: string): { phase: 'closed' | 'failed'; code: string; message: string; sentence: boolean } {
	const known = END_TEXT[code];
	return { phase: known?.phase ?? 'failed', code, message: hostMessage ?? known?.message ?? code, sentence: hostMessage !== undefined };
}

/**
 * Why the view has nothing to show, in words for the failure line; null while it has (or is opening).
 * `sentence`: the message is the host's own, a whole sentence, and stands as one.
 */
function phaseProblem(phase: SessionPhase, code: string, message: string, sentence = false): string | null {
	if (sentence && phase === 'closed') return `${message} Open the terminal to see the agent.`;
	if (sentence && phase === 'failed') return `This session cannot be shown here. ${message}`;
	if (phase === 'closed') return message ? `The session ended (${message}). Open the terminal to see the agent.` : 'The session ended. Open the terminal to see the agent.';
	if (phase === 'failed') return message ? `This session cannot be shown here: ${message}` : `This session cannot be shown here (${code || 'unavailable'}).`;
	return null;
}

/**
 * Two changes as one, for a view that draws both at once. A reset covers whatever came with it. A turn that went
 * and came back is in both lists: the view takes it out first, then draws it.
 */
export function mergeChanges(a: SessionChange, b: SessionChange): SessionChange {
	if (a.reset || b.reset) return { changedTurnIds: [], reset: true };
	const removed = [...new Set([...(a.removedTurnIds ?? []), ...(b.removedTurnIds ?? [])])];
	return { changedTurnIds: [...new Set([...a.changedTurnIds, ...b.changedTurnIds])], ...(removed.length ? { removedTurnIds: removed } : {}), reset: false };
}

/**
 * Whether the turns now are the ones drawn, in their order, with every new one after them. The view draws a turn
 * it does not know at the end, so any other change needs the whole drawn again.
 */
export function onlyAppends(drawn: readonly string[], removed: readonly string[], now: readonly string[]): boolean {
	const left = new Set(now);
	const gone = new Set(removed);
	return drawn.filter((id) => left.has(id) && !gone.has(id)).every((id, i) => now[i] === id);
}

/** One agent's session from the host, as the plugin's session model. */
export class LiveSession implements SessionModelView {
	readonly host = new HostSession3();
	private readonly turns = new Turn3Cache();
	private readonly listeners = new Set<(change: SessionChange) => void>();
	private readonly eachListeners = new Set<() => void>();
	/** What has changed since the views were last told. */
	private waiting: SessionChange | null = null;
	private readonly tell: ReturnType<typeof oncePerFrame>;
	/** Before the whole is drawn again in order: notes the reader's place, and gives back what puts them there. */
	onRedraw: (drawn: readonly string[], now: readonly string[]) => () => void = () => () => {};
	/** The turns the views have drawn, in their order. */
	private drawn: string[] = [];
	state: ConversationState = { turns: [], raw: {} };
	phase: SessionPhase = 'opening';
	private phaseCode = '';
	private phaseMessage = '';
	/** The phase's message is the host's own sentence. */
	private phaseSentence = false;
	attention: Attention | null = null;
	link = false;
	loadingEarlier = false;
	private facts: WaitingFacts = waitingFacts(null);
	private blockClaim: string | null = null;
	private lastPendingId: string | null = null;
	/** Asks the app for the session as it holds it (a broken rev chain), or to open it again (Try again). */
	onResync: () => void = () => {};
	onLoadEarlier: () => void = () => {};
	/** Asks the host for a job as it is now. */
	onJob: (callId: string) => Promise<SessionJob3> = () => Promise.reject(new Error('This job cannot be read from here.'));

	constructor(
		private readonly vocabularies: Vocabularies,
		clock?: FrameClock,
	) {
		this.tell = oncePerFrame(() => {
			const change = this.waiting;
			this.waiting = null;
			if (change) this.deliver(change);
		}, clock);
	}

	get view(): HostView3 | null {
		return this.host.view;
	}
	get format(): AgentVocabulary | null {
		const agent = this.view?.agent;
		return agent === 'codex' ? this.vocabularies.codex : agent === 'claude-code' ? this.vocabularies.claude : null;
	}
	get sessionInfo(): SessionInfo {
		return this.view ? pluginInfo(this.view.info) : {};
	}
	get path(): string | null {
		return this.view?.sessionKey ?? null;
	}
	get loaded(): boolean {
		return this.view !== null;
	}
	/** The app has not handed over the session yet and nothing is wrong: the view says it is loading, not "No session yet". */
	get loading(): boolean {
		return this.view === null && (this.phase === 'opening' || this.phase === 'waiting');
	}
	get readProblem(): string | null {
		return phaseProblem(this.phase, this.phaseCode, this.phaseMessage, this.phaseSentence) ?? this.view?.problem ?? null;
	}
	get agentSession(): string {
		return this.view?.sessionKey ?? '';
	}
	get agentStatus(): AgentStatus {
		return agentStatus({ view: this.view, phase: this.phase, attention: this.attention, link: this.link });
	}
	get blockKind(): BlockKind | null {
		return this.agentStatus === 'blocked' ? this.facts.blockKind : null;
	}
	get request(): PendingRequest | null {
		return this.facts.request;
	}
	get answeredByProtocol(): boolean {
		return this.facts.answeredByProtocol;
	}
	get plan(): string | null {
		return this.facts.plan;
	}
	get connected(): boolean {
		return this.link;
	}
	/** The host's request now, for the responder. */
	get pending(): HostRequest | null {
		return this.view?.pending ?? null;
	}
	get rows(): PromptRow[] {
		return this.view?.rows ?? [];
	}

	/** The subagents and commands at work, for the list over the box. */
	get jobs(): Job3[] {
		return this.view?.jobs ?? [];
	}
	subagentTranscript(callId: string): SubagentTranscript {
		return followSubagent(() => this.onJob(callId));
	}
	commandOutput(callId: string): CommandOutput {
		return followCommand(() => this.onJob(callId));
	}

	claimBlock(toolUseId: string): boolean {
		if (this.blockClaim === toolUseId) return false;
		this.blockClaim = toolUseId;
		return true;
	}

	retryRead(): void {
		this.onResync();
	}

	loadEarlier(): void {
		if (this.loadingEarlier) return;
		this.loadingEarlier = true;
		this.emit({ changedTurnIds: [], reset: false });
		this.onLoadEarlier();
	}

	/** For what draws: told at most once per frame, of everything that changed since. */
	on(listener: (change: SessionChange) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Draws what waits for its frame now: before something that reads the page. */
	drawNow(): void {
		this.tell.flush();
	}

	/** For what follows the session's steps and draws nothing: told at every message. */
	onEach(listener: () => void): () => void {
		this.eachListeners.add(listener);
		return () => this.eachListeners.delete(listener);
	}

	/** One message from the app. */
	receive(m: Exclude<AppMessage, { t: 'reply' }>): void {
		switch (m.t) {
			case 'state': {
				this.setPhase(m.phase, m.code ?? '', m.message ?? '');
				if (m.loadingEarlier === false) this.loadingEarlier = false;
				this.emit({ changedTurnIds: [], reset: false });
				return;
			}
			case 'term':
				this.attention = m.attention;
				this.link = m.link;
				this.emit({ changedTurnIds: [], reset: false });
				return;
			case 'sub': {
				const change = this.host.apply(m.m);
				// The subscription says the phase: live while it carries the session, closed or failed by its end.
				const was = this.phase;
				if (m.m.t !== 'sub.end') this.setPhase('live', '', '');
				if (change === 'resync') {
					this.onResync();
					return;
				}
				if (change && 'ended' in change) {
					const end = endPhase(change.ended, change.message);
					this.setPhase(end.phase, end.code, end.message, end.sentence);
					return this.emit({ changedTurnIds: [], reset: false });
				}
				if (!change) {
					if (this.phase !== was) this.emit({ changedTurnIds: [], reset: false });
					return;
				}
				this.emit({ changedTurnIds: change.changed, removedTurnIds: change.removed, reset: change.reset });
				return;
			}
		}
	}

	/** Protocol 3's answer to `session.earlier`: older turns in front. */
	earlierPage(page: SessionPage3): void {
		// The view keeps the reader's place around older turns by what it has drawn: what waited is drawn first,
		// and the older turns by themselves.
		this.tell.flush();
		this.loadingEarlier = false;
		const change = this.host.page(page);
		this.emit(change ? { changedTurnIds: [], reset: true, earlier: true } : { changedTurnIds: [], reset: false });
		this.tell.flush();
	}

	private setPhase(phase: SessionPhase, code: string, message: string, sentence = false): void {
		this.phase = phase;
		this.phaseCode = code;
		this.phaseMessage = message;
		this.phaseSentence = sentence;
	}

	/** Rebuilds the plugin's state from the host's at once; the views hear what moved at the next frame. */
	private emit(change: SessionChange): void {
		const view = this.view;
		const pendingNow = view?.pending?.id ?? null;
		const pendingMoved = pendingNow !== this.lastPendingId;
		this.lastPendingId = pendingNow;
		this.facts = waitingFacts(view?.pending ?? null);
		if (this.agentStatus !== 'blocked') this.blockClaim = null;
		const plugin: Turn[] = (view?.turns ?? []).map((t) => this.turns.turn(t));
		const turns: Turn[] = withPendingInput(plugin, view?.pending ?? null);
		const earlier = view?.earlier ?? 0;
		this.state = {
			turns,
			raw: {},
			window: {
				turns: turns.length,
				bytes: 0,
				earlier: typeof earlier === 'number' ? Array.from({ length: earlier }, (_, i) => `earlier:${i}`) : [],
				weights: new Map(),
				held: 0,
				...(earlier === 'unknown' ? { unread: true } : {}),
			},
			pendingQueue: (view?.rows ?? []).filter((r) => r.state === 'in-agent').map((r) => r.text),
		};
		// The turn the card reads its call from changes with the request, not with a patch.
		const last = turns.at(-1)?.id;
		if (last && pendingMoved && !change.changedTurnIds.includes(last)) change = { ...change, changedTurnIds: [...change.changedTurnIds, last] };
		this.waiting = this.waiting ? mergeChanges(this.waiting, change) : change;
		this.tell();
		for (const listener of [...this.eachListeners]) listener();
	}

	private deliver(change: SessionChange): void {
		// In the session's order, and only turns it still has: a turn can come and go between two frames.
		const turns = this.state.turns.map((t) => t.id);
		const at = new Map(turns.map((id, i) => [id, i] as const));
		const changedTurnIds = change.changedTurnIds.filter((id) => at.has(id)).sort((a, b) => at.get(a)! - at.get(b)!);
		// A session opened on its tail is said again once it is read whole, with turns in front of those drawn: drawn
		// again in order, as when older turns are loaded, which keeps the reader's place.
		const inOrder = change.reset || onlyAppends(this.drawn, change.removedTurnIds ?? [], turns);
		const told: SessionChange = inOrder ? { ...change, changedTurnIds } : { changedTurnIds: [], reset: true, earlier: true };
		const after = told.reset && told.earlier ? this.onRedraw(this.drawn, turns) : null;
		this.drawn = turns;
		for (const listener of [...this.listeners]) listener(told);
		after?.();
	}
}

/** The registry the surface and the queue ask: one session, whatever the ids. */
export function liveModels(model: LiveSession): SessionModels {
	return { acquire: (): SessionHandleOf<SessionModelView> => ({ model, release: () => {} }) };
}

type WithoutKey<R> = R extends { sessionKey: string } ? Omit<R, 'sessionKey'> : never;
/** What the page can ask of its session: protocol 3's request, without the key of the session it is about. */
export type SessionRequest = WithoutKey<PageRequest>;
type QueueAction = Extract<SessionRequest, { t: 'session.queue' }>['action'];
type SessionAnswered = Extract<HostMessage, { t: 'session.answered' }>;

/** Asks the host about the session shown now and gives its answer's body; rejects with a {@link BridgeError}. */
export type AskSession = (request: SessionRequest) => Promise<unknown>;

const notOpen = (message: string) => new BridgeError('not-open', message);
const NOT_OPEN = 'The session is not open yet.';

/** The one way the page's requests leave for its session: with its key, and none before it is open. */
export function askSession(bridge: BridgeClient, model: LiveSession): AskSession {
	return async ({ t, ...request }) => {
		const sessionKey = model.view?.sessionKey;
		if (!sessionKey) throw notOpen(NOT_OPEN);
		return (await bridge.request({ t: 'req', body: { t, sessionKey, ...request } })).body;
	};
}

/** How many older turns one "Load earlier" asks for. */
const EARLIER_TURNS = 20;

/** Loads older turns in front of those the page holds. */
export async function loadEarlier(ask: AskSession, model: LiveSession): Promise<void> {
	if (!model.view) throw notOpen(NOT_OPEN);
	const first = model.view.turns[0];
	if (!first) throw notOpen('There are no turns to load before.');
	model.earlierPage((await ask({ t: 'session.earlier', before: first.id, turns: EARLIER_TURNS })) as SessionPage3);
}

/** A subagent or background command as it is now. */
export async function readJob(ask: AskSession, callId: string): Promise<SessionJob3> {
	try {
		return (await ask({ t: 'session.job', callId })) as SessionJob3;
	} catch (error) {
		throw new Error(readable(error));
	}
}

/** A failure in words for the prompt box and the card. */
function readable(error: unknown): string {
	if (error instanceof BridgeError) {
		switch (error.code) {
			case 'timeout':
				return 'The phone did not hear back from the host.';
			case 'not-open':
				return NOT_OPEN;
			case 'busy':
				return 'The agent is busy.';
			case 'blocked':
				return 'The agent is waiting for an answer first.';
			case 'request-gone':
				return 'Already answered.';
			case 'tap-required':
				return 'Answer with a tap on the phone.';
			case 'unsupported':
				return 'The host cannot do this from the phone yet.';
			default:
				return error.message || error.code;
		}
	}
	return error instanceof Error ? error.message : String(error);
}

const UNCONFIRMED = 'The agent has not confirmed it got this prompt.';

/** A prompt the host refused for the agent's state alone: how to send it instead, or null. */
function otherWay(error: unknown, when: 'now' | 'steer'): 'now' | 'steer' | null {
	if (!(error instanceof BridgeError)) return null;
	if (when === 'steer' && error.code === 'not-working') return 'now';
	if (when === 'now' && error.code === 'busy') return 'steer';
	return null;
}

/**
 * Whether the native view queues a prompt written while the agent works (ADR-0010), from the settings page.
 * On by default; off, the prompt goes to the agent at once and shows as sent, then as Claude's own queue
 * holds it ("Queued in Claude").
 */
export const NATIVE_QUEUE_KEY = 'gj-native-queue';

export function nativeQueueOn(store: Pick<Storage, 'getItem'>): boolean {
	return store.getItem(NATIVE_QUEUE_KEY) !== 'off';
}

/** Whether the empty prompt box folds to one row while it is not in use, from the settings page. On by default. */
export const FOLD_BOX_KEY = 'gj-fold-box';

export function foldBoxOn(store: Pick<Storage, 'getItem'>): boolean {
	return store.getItem(FOLD_BOX_KEY) !== 'off';
}

/** How the native view reaches the host: prompts, interrupts, answers, settings. */
export class LiveSenders implements PromptSender, WaitingResponder, KeySender {
	/** Prompts sent from this page, by promptId: only those get "Try again" and "Send anyway" here. */
	private readonly mine = new Map<string, string>();

	constructor(
		private readonly ask: AskSession,
		private readonly model: LiveSession,
	) {}

	async send(_paneId: string, text: string, images?: readonly unknown[], options?: PromptSendOptions): Promise<void> {
		if (images?.length) throw new Error('Pictures cannot be sent from the phone yet.');
		if (options?.sendAnyway) {
			await this.queueAction(options.sendAnyway, 'send-anyway');
			return;
		}
		const promptId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
		// The box's own send while the agent works is taken in at the agent's next step.
		const when = this.model.agentStatus === 'working' ? 'steer' : 'now';
		this.mine.set(promptId, text);
		try {
			await this.ask({ t: 'session.prompt', promptId, text, when });
		} catch (error) {
			// The turn ended, or began, between what this page saw and what the host saw: once more, the other way.
			const other = otherWay(error, when);
			if (other) {
				try {
					await this.ask({ t: 'session.prompt', promptId, text, when: other });
					return;
				} catch (again) {
					this.mine.delete(promptId);
					throw new Error(readable(again));
				}
			}
			this.mine.delete(promptId);
			throw new Error(readable(error));
		}
	}

	imagesUnavailable(): string {
		return 'the phone cannot send pictures to agents yet';
	}

	async interrupt(): Promise<void> {
		try {
			await this.ask({ t: 'session.interrupt' });
		} catch (error) {
			throw new Error(readable(error));
		}
	}

	canInterrupt(): boolean {
		return this.model.view !== null;
	}

	/** Whether a prompt went from this page's box (not through the host's queue). */
	isMine(promptId: string): boolean {
		return this.mine.has(promptId);
	}

	unconfirmed(): { message: string; intentId: string } | null {
		const row = this.model.rows.find((r) => (r.state === 'unconfirmed' || r.state === 'failed') && this.mine.has(r.promptId));
		if (!row) return null;
		return { message: row.state === 'failed' ? (row.error ?? 'The prompt could not be sent.') : (row.error ?? UNCONFIRMED), intentId: row.promptId };
	}

	delivered(_paneId: string, intentId: string): { text: string } | null {
		const text = this.mine.get(intentId);
		if (text === undefined || this.model.rows.some((r) => r.promptId === intentId)) return null;
		return { text };
	}

	async recheck(_paneId: string, intentId: string): Promise<boolean> {
		await this.queueAction(intentId, 'retry');
		return !this.model.rows.some((r) => r.promptId === intentId && (r.state === 'unconfirmed' || r.state === 'failed'));
	}

	private async queueAction(promptId: string, action: 'retry' | 'send-anyway'): Promise<void> {
		try {
			await this.ask({ t: 'session.queue', promptId, action });
		} catch (error) {
			throw new Error(readable(error));
		}
	}

	/** The waiting card's answer, in the host's terms, for the request waiting now. */
	async respond(_paneId: string, requestId: string, answer: WaitingAnswer): Promise<void> {
		const pending = this.model.pending;
		if (!pending || pending.id !== requestId) throw new Error('Already answered.');
		const wire = hostAnswer(answer, pending);
		if (!wire) throw new Error('The host cannot take this answer from the phone.');
		let answered: Partial<SessionAnswered>;
		try {
			answered = ((await this.ask({ t: 'session.answer', requestId, answer: wire })) ?? {}) as Partial<SessionAnswered>;
		} catch (error) {
			throw new Error(readable(error));
		}
		if (answered.ok || answered.outcome === 'gone') return;
		throw new Error(answered.error || (answered.outcome === 'refused' ? 'The agent refused the answer.' : 'The answer may not have arrived.'));
	}

	/** The one key press the plugin's card makes itself: the trust prompt's, which the host answers. */
	async sendKeys(_paneId: string, keys: readonly string[]): Promise<void> {
		const pending = this.model.pending;
		if (keys.join(' ') !== 'Down Enter' || pending?.kind !== 'trust') throw new Error('Answer this in the terminal.');
		try {
			await this.ask({ t: 'session.answer', requestId: pending.id, answer: { t: 'trust' } });
		} catch (error) {
			throw new Error(readable(error));
		}
	}

	/** The pickers under the prompt box, for the settings the host lets the phone change; null for none. */
	settings(): SessionSettingsSender | null {
		const info = this.model.view?.info;
		if (!info) return null;
		const pickers = { model: info.model, effort: info.effort, mode: info.mode } as const;
		const settings = (Object.keys(pickers) as SessionSetting[]).filter((s) => pickers[s]?.enabled);
		if (!settings.length) return null;
		const set = async (setting: SessionSetting, value: string, scope: 'session' | 'default', ask?: (q: SettingQuestion) => Promise<boolean>) => {
			const confirm = pickers[setting]?.confirm?.[value];
			if (confirm && ask && !(await ask({ title: 'Change it?', body: confirm, confirm: 'Yes, change it', cancel: 'Cancel' }))) return;
			try {
				await this.ask({ t: 'session.setting', setting, value, scope });
			} catch (error) {
				throw new Error(readable(error));
			}
		};
		return {
			// Model and effort share one menu, so one choice of what a pick applies to.
			scopes: info.model.scopes.includes('default') && info.effort?.scopes.includes('default') ? ['session', 'default'] : ['session'],
			settings,
			// Codex takes a change for its next turn. Claude's is made in its own picker, which opens at rest only.
			midTurn: this.model.view?.agent !== 'claude-code',
			choices: (_paneId, setting): readonly SettingChoice[] | null => pickers[setting]?.options.map((o) => ({ value: o.id, label: o.label })) ?? null,
			setModel: (_paneId, model, scope, ask) => set('model', model, scope, ask),
			setEffort: (_paneId, effort, scope) => set('effort', effort, scope),
			setMode: (_paneId, mode, ask) => set('mode', mode, 'session', ask),
		};
	}
}

/** What the plugin's view asks of a pane's queue (`queueRows.ts`, `promptBox.ts`, `surface.ts`). */
type QueueFace = Pick<PaneQueue, 'rows' | 'pausedReason' | 'on' | 'holds' | 'canSendNow' | 'add' | 'take' | 'discard' | 'sendNow' | 'suspend'>;

/** How long a row this page added or took out is shown its own way before the host's rows decide. */
const SETTLE_MS = 3000;

/**
 * The host's prompt queue (ADR-0010) as the plugin's view knows a queue. The rows are the host's: what any
 * device queued for this agent, sent by the host when the turn ends, whether or not this page is open.
 * Adding, editing, discarding and Send now are requests to the host; a row this page just added shows at
 * once, and one it took out goes at once, until the host's rows say the same.
 */
export class HostQueue implements QueueFace {
	/** Rows added here that the host has not shown yet, or could not take. */
	private added: QueuedPrompt[] = [];
	/** The whole text of rows added here: the host's rows are cut at its wire limit. */
	private readonly texts = new Map<string, string>();
	/** Rows taken out here (Edit, Discard) that the host may still show for a moment. */
	private readonly gone = new Set<string>();
	/** Rows with a request under way. */
	private readonly acting = new Set<string>();
	private readonly listeners = new Set<() => void>();
	readonly pausedReason = null;

	constructor(
		private readonly ask: AskSession,
		private readonly model: LiveSession,
		private readonly senders: LiveSenders,
		private readonly notify: (message: string) => void = () => {},
		/** Whether a prompt from the box is held here at all ({@link nativeQueueOn}); read per send. */
		private readonly enabled: () => boolean = () => true,
	) {
		model.onEach(() => {
			// A row the host took and now shows is the host's from here on, also when it goes again before a frame.
			const shown = new Set(model.rows.map((r) => r.promptId));
			this.added = this.added.filter((r) => r.sending || r.error !== null || !shown.has(r.id));
		});
		model.on(() => this.changed());
	}

	/** The host's queued rows, then this page's not yet there. */
	get rows(): readonly QueuedPrompt[] {
		const host = this.model.rows
			.filter((r) => (r.state === 'queued' || r.state === 'failed' || r.state === 'unconfirmed') && !this.senders.isMine(r.promptId) && !this.gone.has(r.promptId))
			.map((r): QueuedPrompt => ({
				id: r.promptId,
				text: this.texts.get(r.promptId) ?? r.text,
				images: [],
				sending: this.acting.has(r.promptId),
				error: r.state === 'queued' ? null : (r.error ?? (r.state === 'unconfirmed' ? UNCONFIRMED : 'Not sent.')),
				...(r.state === 'unconfirmed' ? { unconfirmed: r.promptId } : {}),
			}));
		const shown = new Set(this.model.rows.map((r) => r.promptId));
		return [...host, ...this.added.filter((r) => !shown.has(r.id))];
	}

	on(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** As the plugin's queue holds: while the agent works, and behind rows already waiting. */
	holds(status: AgentStatus): boolean {
		// Off: the box sends at once; rows already waiting (from here earlier, or another device) still show.
		if (!this.enabled()) return false;
		if (status === 'working') return true;
		return this.rows.length > 0 && status !== 'unknown';
	}

	canSendNow(status: AgentStatus): boolean {
		return status === 'working' || status === 'idle' || status === 'done';
	}

	add(text: string, images: readonly unknown[] = []): QueuedPrompt {
		const promptId = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
		const row: QueuedPrompt = { id: promptId, text, images: [], sending: false, error: images.length ? 'Pictures cannot be sent from the phone yet.' : null };
		this.added = [...this.added, row];
		this.texts.set(promptId, text);
		this.changed();
		if (!images.length) void this.queue(row);
		return row;
	}

	/** Edit: the row leaves the host's queue, and its words go back to the box. */
	take(id: string): QueuedPrompt | null {
		const row = this.rows.find((r) => r.id === id);
		if (!row || row.sending) return null;
		this.remove(row, 'edit');
		return row;
	}

	discard(id: string): boolean {
		const row = this.rows.find((r) => r.id === id);
		if (!row || row.sending) return false;
		this.remove(row, 'discard');
		return true;
	}

	async sendNow(id: string): Promise<void> {
		const row = this.rows.find((r) => r.id === id);
		if (!row || row.sending) return;
		// One the host never took: queue it again.
		if (this.added.some((r) => r.id === id)) {
			if (row.error !== null && !row.images.length) await this.queue({ ...row, error: null });
			return;
		}
		await this.act(id, row.unconfirmed !== undefined ? 'send-anyway' : 'send-now');
	}

	/** The host's queue is not held back from here: the pickers the phone drives are the host's own. */
	suspend(): () => void {
		return () => {};
	}

	private async queue(row: QueuedPrompt): Promise<void> {
		this.added = this.added.map((r) => (r.id === row.id ? { ...row, sending: true } : r));
		this.changed();
		try {
			await this.ask({ t: 'session.prompt', promptId: row.id, text: row.text, when: 'queue' });
		} catch (error) {
			this.added = this.added.map((r) => (r.id === row.id ? { ...row, sending: false, error: readable(error) } : r));
			this.changed();
			this.notify(`Could not queue the prompt (${readable(error)})`);
			return;
		}
		// The host has it; its rows show it from the next patch. A row sent at once never shows as queued.
		this.added = this.added.map((r) => (r.id === row.id ? { ...row, sending: false } : r));
		setTimeout(() => {
			this.added = this.added.filter((r) => r.id !== row.id);
			this.changed();
		}, SETTLE_MS);
		this.changed();
	}

	private remove(row: QueuedPrompt, action: 'edit' | 'discard'): void {
		this.texts.delete(row.id);
		if (this.added.some((r) => r.id === row.id)) {
			this.added = this.added.filter((r) => r.id !== row.id);
			// One the host never took is only here; one on its way to the host is taken out there too.
			if (row.error !== null) return this.changed();
		}
		this.gone.add(row.id);
		this.changed();
		void this.ask({ t: 'session.queue', promptId: row.id, action }).then(
			() => setTimeout(() => (this.gone.delete(row.id), this.changed()), SETTLE_MS),
			(error: unknown) => {
				this.gone.delete(row.id);
				this.changed();
				// Gone on the host already (sent, or taken out on another device): nothing to say.
				if (!(error instanceof BridgeError && error.code === 'stale')) this.notify(`Could not ${action === 'edit' ? 'take back' : 'discard'} the queued prompt (${readable(error)})`);
			},
		);
	}

	private async act(id: string, action: QueueAction): Promise<void> {
		this.acting.add(id);
		this.changed();
		try {
			await this.ask({ t: 'session.queue', promptId: id, action });
		} catch (error) {
			if (!(error instanceof BridgeError && error.code === 'stale')) this.notify(`Could not send the queued prompt (${readable(error)})`);
		} finally {
			this.acting.delete(id);
			this.changed();
		}
	}

	private changed(): void {
		for (const listener of [...this.listeners]) listener();
	}
}
