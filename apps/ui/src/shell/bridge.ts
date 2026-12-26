// The bridge between the phone app and its shell pages (design 07, F3a), version 1: the agents panel, the
// workspace panel and the settings page, each in its own WebView inside the app's native frame.
//
// Like the native view's bridge (src/native/bridge.ts), the page has no link of its own. The app holds the
// host's state in `:core` and sends the page two things whenever they change: the `world` (machines,
// spaces, agents, shells and the Chief of Staff, as the lists need them) and the `prefs` (the settings the
// pages draw by, and the panels' own choices: machine and arrangement). The page sends back what the reader
// did; none of it has a reply, since the app answers with a new `world` or `prefs`.
//
// A page in a panel is also sent the `panel`: what the frame puts in it (#10). The pin, when the window can
// dock, and the call, when the call sits on one of the page's rows (a Chief of Staff's spot in the docked
// agents panel). The page draws both and says when the reader taps them; it does not know why they are there.
// The settings page says how deep in its own pages the reader is (`depth`), so the app's Back steps out of
// them first (`back`) before it leaves the page.
//
// The transport is `WebViewCompat.addWebMessageListener` for the app's own origin, as in F2. The app's side
// is android/app-phone/.../shell/ShellPageBridge.kt, its words ShellCodec.kt; both sides are checked against
// fixtures/bridge/shell.

import type { Density, Display, Reading, Shape, Zen } from '../../../../packages/theme/src/axes.ts';
import type { SubHead } from './workspace.ts';

export const SHELL_VERSION = 1;

export type Attention = 'blocked' | 'done' | 'working' | 'idle';
/** A row's state: the host's attention, or `error` when the agent reported one (attention is then blocked). */
export type RowState = Attention | 'error';

export interface WorldMachine {
	name: string;
	state: 'local' | 'connected' | 'unreachable';
	why?: string;
}

export interface WorldTab {
	id: string;
	/** '' → the tab's position. */
	name: string;
	terminals: string[];
}

export interface WorldSpace {
	id: string;
	name: string;
	folder: string;
	tabs: WorldTab[];
}

/** One row: a terminal (`term:<addr>`) or a line the host sends without a workspace (`line:<id>`). */
export interface WorldEntry {
	key: string;
	addr?: string;
	lineId?: string;
	machine: string;
	name: string;
	/** `claude-code`, `codex`, `cos`, a shell's name, … */
	agent?: string;
	space?: string;
	tab?: string;
	state: RowState;
	/** What a blocked agent waits for: `permission`, `question`, … */
	kind?: string;
	msg?: string;
	/** When the state last changed (epoch ms). */
	at?: number;
	pinned: boolean;
	/** The address of the agent that started this one. */
	parent?: string;
	/** On a machine the host cannot reach, or a line the host reports offline. */
	offline?: boolean;
	cwd?: string;
	/** Where the host says it is ("vault / 1"). */
	where?: string;
	/** Design 10: the usage account this agent spends from, an id of `WorldMessage.usage.accounts`. */
	account?: string;
	/** A Chief of Staff's second line. */
	note?: string;
}

/** App → page: what the lists draw. */
export interface WorldMessage {
	v: 1;
	t: 'world';
	/** The app's clock when it sent this (epoch ms): ages are counted from it. */
	now: number;
	link: 'up' | 'connecting' | 'down';
	/** The host's name, when it has said. */
	host?: string;
	/** The row in the middle now, by key. */
	current: string | null;
	machines: WorldMachine[];
	spaces: WorldSpace[];
	cos: WorldEntry[];
	agents: WorldEntry[];
	shells: WorldEntry[];
	/** Design 10: every account's usage as the app's usage shelf draws it, when the app has any. */
	usage?: UsageView;
}

// Design 10: usage, as the app's UsageShelf derives it (android core, UsageShelf.kt) and the gallery's usageKit
// draws it. Every rule is applied already; times are clock strings ("17:30" today, "Fri 09:00"), never ages.

export type UsageLevel = 'ok' | 'warn' | 'critical' | 'full' | 'unknown';

export interface UsageWindowView {
	id: string;
	/** '5h', '7d', or a scoped window's label. */
	code: string;
	scoped: boolean;
	/** null: unknown, or its reset has passed. */
	percent: number | null;
	level: UsageLevel;
	reset: string | null;
	resetShort: string | null;
	/** When a passed reset happened. */
	rolled: string | null;
	stale: boolean;
	/** Windows of a day or longer: how far through it we are (0–1), and whether it is spent 10 points faster. */
	pace: { at: number; ahead: boolean } | null;
}

export interface UsageNote {
	kind: 'state' | 'reset' | 'reset-scoped' | 'pace' | 'credits';
	level: UsageLevel;
	/** The least detail that shows it: 1 essentials, 2 with resets, 3 everything. */
	detail: 1 | 2 | 3;
	/** It stands in for something the fuller details draw themselves. */
	only?: 1;
	text: string;
}

export interface UsageAccountView {
	id: string;
	provider: 'claude' | 'codex';
	label: string;
	/** '' when the host does not know it. */
	plan: string;
	running: number;
	isDefault: boolean;
	inUse: boolean;
	state: 'ok' | 'blocked' | 'blockEnded' | 'relogin' | 'unknown';
	usableAt: string | null;
	blockedBy: string | null;
	level: UsageLevel;
	/** The known window closest to its limit; null for an account with no windows. */
	tight: UsageWindowView | null;
	windows: UsageWindowView[];
	credits: { unlimited: boolean | null; balance: string | null; usedPercent: number | null; resetsAt: string | null } | null;
	failing: { kind: string; retryAt: string | null } | null;
	notes: UsageNote[];
}

export interface UsageView {
	/** The newest figure's time, on the phone's clock. */
	readAt: string | null;
	age: 'fresh' | 'aging' | 'old' | 'none';
	/** The paired host's name. */
	host: string | null;
	total: number;
	accounts: UsageAccountView[];
	problems: Array<{ source: string; message: string }>;
}

/** The host's theme as the pages get it (PrefsMessage.hostTheme). */
export interface HostThemeView {
	id: string;
	name: string;
	light: boolean;
	dark: boolean;
	css: string;
}

/** App → page: the settings, by the names the pages `pick`. */
export interface PrefsMessage {
	v: 1;
	t: 'prefs';
	// What applies (ADR-0016), resolved by the app (it knows the phone's dark mode and whether it is a tablet):
	// the attributes every sheet selects on (theme-attrs.js `applyThemeAttrs`).
	/** The theme's id (`default`, `melange` …, `omarchy` for the host's). */
	theme: string;
	mode: 'light' | 'dark';
	/** OLED black applies (a dark mode with the switch on). */
	oled: boolean;
	dens: Density;
	shape: Shape;
	/** The native view's reading size; `follow` is the density's. */
	read: Reading;
	/** The display that applies (ADR-0020): `ink` on an e-ink screen. Optional: an older app does not send it (screen). */
	display?: Display;
	/** Zen: secondary detail is put away (counts, ages, rings, second lines). What applies and the choice are one value: there is no auto. Optional for an older app (off). */
	zen?: Zen;
	/** The same mode in the older words, for a page that reads only that. */
	resolved: 'natt' | 'dag';
	// The choices, as the settings page shows and sets them.
	/** Which theme shows: the light one, the dark one, or the phone's choice. */
	appearance: 'auto' | 'light' | 'dark';
	/** The theme shown in light, and the one shown in dark: ids of themes with that mode. */
	lightTheme: string;
	darkTheme: string;
	oledBlack: boolean;
	/** Density; auto is the device's (packages/theme/src/axes.ts). Not the rows' own `density`. */
	densityAxis: 'auto' | Density;
	shapeAxis: 'auto' | Shape;
	readingSize: Reading;
	/** The display; auto is the device's (ink on a known e-ink device). Optional for an older app. */
	displayAxis?: 'auto' | Display;
	/** Why `auto` means ink on this device (the app's e-ink detection, e.g. `brand=onyx`); absent when it is not e-ink. */
	einkDetected?: string;
	/** The terminal's colours: the theme's, or always the default theme's dark or light ones. */
	termColors: 'theme' | 'dark' | 'light';
	/**
	 * The three font settings (packages/theme/src/fonts.ts `FONT_CHOICES`), apart from the theme: nothing to
	 * resolve, so each is both the choice and what applies (`data-font-ui` …). `fontRead` `ui` is the UI font.
	 */
	fontUi: string;
	fontRead: string;
	fontMono: string;
	/**
	 * The host's theme ("current Omarchy theme"), once a host with one has sent it: its id and name, the modes it
	 * has (the pickers offer it for those), and its values as a sheet (`:root[data-theme='omarchy'][data-mode=…]`).
	 * Read only.
	 */
	hostTheme: HostThemeView | null;
	scale: number;
	lines: 'two' | 'one';
	ind: 'ring' | 'dot' | 'edge' | 'tag';
	density: 'roomy' | 'tight';
	preset: 'needs' | 'space' | 'machine' | 'recent';
	/** The machine chips' selection; null is All. */
	machine: string | null;
	viewClaude: 'native' | 'terminal';
	viewCodex: 'native' | 'terminal';
	termFont: number;
	railKeys: number;
	// Usage (design 10): the choices of src/gallery/usagePrefs.js, by its keys and values. The top bar's
	// (`usageBar`) is held back and the widget's layout is each widget's own, so the app keeps neither.
	usageSide: 'workspace' | 'agents';
	usageDock: 'off' | 'line' | 'lines' | 'open';
	/** Usage in the permanent notification: never, always, or only while a window is at 75 % or more. */
	usageNote: 'off' | 'always' | 'near';
	usageDockLayout: 'side' | 'stacked' | 'tightest' | 'columns';
	meter: 'bar' | 'pips' | 'ring';
	usageDensity: 'roomy' | 'tight';
	usageDetail: 'auto' | 'sparse' | 'full';
	usageWhich: 'use' | 'all';
	/** Whether notifications are sent now: the bell is on and no mute runs. Setting it on also ends a mute. */
	notify: boolean;
	version: string;
	// What is sent (F3b), by the names of the gallery's notification settings.
	permission: boolean;
	question: boolean;
	error: boolean;
	done: boolean;
	machineDown: boolean;
	/**
	 * Left out by an app whose notification gate does not act on it (iPad, iPhone and Mac, until they have calls
	 * and a notification service): the settings page then does not offer it. So with `inCall`, `quiet`, `quietNeeds`.
	 */
	workers?: boolean;
	onScreen: boolean;
	inCall?: boolean;
	quiet?: boolean;
	quietNeeds?: boolean;
	actions: boolean;
	lock: 'all' | 'hide';
	/** Stay connected in the background. */
	background: boolean;
	/** Mute 1 h from the permanent notification runs until then (epoch ms), or null. Read only. */
	muteUntil: number | null;
	/** Whether Android lets the app notify at all. Read only. */
	canNotify: boolean;
	/** Whether Android's battery optimisation is off for the app. Read only. */
	battery: 'unrestricted' | 'optimized';
	// Calls and the phone (what the old native settings screen held).
	/** Hold music while the call waits (on hold or parked). */
	holdMusic: boolean;
	/** Hold music also while the agent works on what was asked. */
	holdMusicWorking: boolean;
	/** Whether talking to a parked call brings its voice back; the microphone is open meanwhile. Only from an app that asks (Linux). */
	callWake?: boolean;
	/** The microphone and the speaker for calls, by name; empty is the system's. Only from an app that can pick (Linux). */
	callMic?: string;
	callSpeaker?: string;
	/** Those there are to pick from; null until the app has looked. Read only. */
	callDevices?: { mics: string[]; speakers: string[] } | null;
	/** The hold music's stream: one of `holdStreams`, or the reader's own address. */
	holdStream: string;
	/** The ready-made streams. Read only. */
	holdStreams: Array<{ name: string; url: string }>;
	/** What the assistant gesture does: call the Chief of Staff, or open the app. */
	assist: 'callCos' | 'openApp';
	/** Whether the app is Android's digital assistant (the gesture reaches it only then). Read only. */
	assistant: boolean;
	/** Which renderer draws terminals: `ghostty` or `termlib`, or one of [engines]. */
	terminalEngine: string;
	/** The renderers there are to pick from, by name. Only from an app that names its own (Linux). */
	engines?: string[];
	/** Whether the screen stays on while the app is open: never, while charging, or always. Only from an app that can (iOS). */
	keepAwake?: 'off' | 'charging' | 'on';
	/** The panels' header: machine chips and the arrange row, two menus, or auto (menus where a panel is narrow). Only from an app that keeps it (iOS). */
	filters?: 'auto' | 'menus' | 'chips';
	/** What the terminal's keys say: Ctrl, Alt, Esc, or the Mac's signs (⌃ ⌥ ⎋). What they send is the same. Only from an app that has both (iOS). */
	termKeys?: 'text' | 'mac';
	/** The host's "Require a tap to approve"; null until the host has said. Read only: set with a `host.setting` request. */
	requireTap: boolean | null;
	/** The host's "Park the call after", in seconds (0: never); null from a host that does not park. Read only, as requireTap. */
	parkAfter: number | null;
	/**
	 * The host's live provider for each kind of line (Chief of Staff, Codex sessions, Claude Code), named as
	 * the host names them; sent only by a host that offers a choice. Read only: set with a `host.setting` request.
	 */
	live?: LiveChoices;
	/** The live providers the host offers for each kind of line; sent with `live`. Read only. */
	liveOptions?: { [K in LiveKind]: string[] };
	/** The host's version, once it has said. Read only. */
	hostVersion: string | null;
}

/** The kinds of line the host picks a live provider for. */
export type LiveKind = 'cos' | 'codex' | 'claude';
/** The live provider chosen for each kind of line: the host's names (`fused`, `stock`, `mediated`, ...), never a fixed list. */
export type LiveChoices = { [K in LiveKind]: string };

/** What a voice session's strip says (lib.js `voiceStrip`); `parked` is the call waiting while work runs. */
export type VoiceState = 'ringing' | 'listening' | 'speaking' | 'muted' | 'hold' | 'parked';

/** The call as the page draws it on the row of the line it is on. */
export interface PanelVoice {
	lineId: string;
	state: VoiceState;
	/** m:ss, or null while there is none (ringing, parked). */
	time: string | null;
	/** The middle shows another line: a tap on the row goes there, not to the call screen. */
	elsewhere: boolean;
	/** The last thing said: by the reader (`you`), or by the line. */
	caption: { you: boolean; text: string } | null;
}

/** App → panel page: what the frame puts in it. Sent again whenever it changes. */
export interface PanelMessage {
	v: 1;
	t: 'panel';
	/** The pin in the panel's header: dock the panel, undock it, or none (the window cannot dock). */
	pin: 'dock' | 'undock' | null;
	/** The call, when it sits on one of this page's rows. */
	voice: PanelVoice | null;
}

/** App → page: the reader pressed Back while the page said it was inside its own pages (`depth` above 0). */
export interface BackMessage {
	v: 1;
	t: 'back';
}

/** App → panel page: the reader's key put the focus here: in the list, or in the agents panel's search. Only from an app with shortcuts (iOS, Mac). */
export interface FocusMessage {
	v: 1;
	t: 'focus';
	what: 'list' | 'find';
}

/** App → agents panel: open the row before or after the one in the middle, in the list's own order; [waiting]: among those that need the reader, round and round. */
export interface StepMessage {
	v: 1;
	t: 'step';
	by: 1 | -1;
	waiting: boolean;
}

/**
 * App → page (protocol 3): a message of the page's workspace subscription, as the host sent it: the header's
 * fields and the body, unread by the app, in `m` (as the native view's bridge has it). The page keeps the
 * workspace itself (shell/workspace.ts).
 */
export interface SubMessage {
	v: 1;
	t: 'sub';
	m: SubHead & { body: unknown };
}

/**
 * App → page: the answer to the page's `req`, as the native view's bridge has it. `body` is the host's answer
 * (`term.started`'s `{addr, lineId?}`, nothing for an `ack`); a failure has the host's or the app's code.
 */
export type ReplyMessage =
	| { v: 1; t: 'reply'; id: string; ok: true; body?: unknown }
	| { v: 1; t: 'reply'; id: string; ok: false; code: string; message: string };

export type ShellAppMessage = WorldMessage | PrefsMessage | PanelMessage | BackMessage | FocusMessage | StepMessage | SubMessage | ReplyMessage;

/**
 * What a page may ask the host through the app (protocol 3's `req`): v1's request without `v` and `reqId`.
 * The pages start agents and act on a row themselves (#34): start, interrupt or stop, pin, mark unread.
 * The settings page sets what the host stores (`host.setting`) and checks or installs Claude's hook on a
 * machine (`claude.hook`); the app makes those two itself, as v1 messages, and answers as for the others.
 */
export type ShellRequest =
	| { t: 'term.start'; machine?: string; cwd: string; agent: 'claude' | 'codex' | 'codex-plain' | 'shell'; spaceId?: string; name?: string }
	| { t: 'term.stop'; addr: string; how: 'interrupt' | 'kill' }
	| { t: 'term.mark'; addr: string; unread?: true; pinned?: boolean }
	| { t: 'host.setting'; requireTap?: boolean; parkAfterSec?: number; live?: { kind: LiveKind; provider: string } }
	| { t: 'claude.hook'; machine?: string; action: 'check' | 'install' };

/** The answer to `claude.hook`: the hook's state on that machine (v1's `claude.hook.state` without `reqId`). */
export interface HookStateBody {
	machine: string;
	state: 'installed' | 'outdated' | 'missing' | 'refused' | 'unavailable';
	settingsPath?: string;
	scriptPath?: string;
	why?: string;
}

/** A failed request: the host's code (`unknown-terminal`, `link-lost`, …) or the page's own `timeout`. */
export class ShellRequestError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

/** The notification settings that are on or off (F3b). */
export const NOTIFY_FLAGS = [
	'permission', 'question', 'error', 'done', 'machineDown', 'workers', 'onScreen', 'inCall', 'quiet', 'quietNeeds', 'actions', 'background',
] as const;

/** A setting or panel choice the page can set, and its value's type. */
export type SetName = keyof Omit<
	PrefsMessage,
	'v' | 't' | 'theme' | 'mode' | 'oled' | 'dens' | 'shape' | 'read' | 'resolved' | 'hostTheme' | 'version' | 'muteUntil' | 'canNotify' | 'battery' | 'holdStreams' | 'callDevices' | 'engines' | 'assistant' | 'requireTap' | 'parkAfter' | 'live' | 'liveOptions' | 'hostVersion'
>;

export interface Rect {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** Page → app. */
export type ShellPageMessage =
	| { v: 1; t: 'ready' }
	/** The workspace this page holds lost its place (a patch that does not follow): the app subscribes again. */
	| { v: 1; t: 'resync' }
	/** Open this row in the middle. */
	| { v: 1; t: 'open'; key: string }
	/** Call this agent's line. */
	| { v: 1; t: 'call'; lineId: string }
	| { v: 1; t: 'set'; name: SetName; value: string | number | boolean | null }
	/**
	 * Settings, or back out of this page; Android's notification settings for the app, or its battery
	 * optimisation (F3b); the usage page (design 10). From the settings page, the app's own small pages: the
	 * host's pairing (`pair`) and the watch's (`watch`), and Android's choice of digital assistant (`assistant`).
	 */
	| { v: 1; t: 'go'; to: 'settings' | 'back' | 'androidNotifications' | 'battery' | 'usage' | 'pair' | 'watch' | 'assistant' }
	/** Where a sideways drag is the page's own (a chip row that scrolls), in CSS px from the page's top left. */
	| { v: 1; t: 'zones'; rects: Rect[] }
	/** The pin in the panel's header: the app docks or undocks the panel, as the `panel` said it would. */
	| { v: 1; t: 'pin' }
	/** On the call's row: open it (as a tap on the voice strip does), or mute, hold or hang up. */
	| { v: 1; t: 'voice'; act: 'open' | 'mute' | 'hold' | 'hangUp' }
	/** How many of its own pages deep the reader is (0: the top); above 0 the app sends Back here first. */
	| { v: 1; t: 'depth'; depth: number }
	/** A request to the host; the app answers with a `reply` of the same id. */
	| { v: 1; t: 'req'; id: string; body: ShellRequest };

/** What a page sees of the injected object (the app's web message listener, or a test's fake). */
export interface ShellPort {
	postMessage(message: string): void;
	onmessage: ((event: { data: unknown }) => void) | null;
}

/** Reads one message from the app; null for anything that is not a v1 shell message this page knows. */
export function parseShellMessage(data: unknown): ShellAppMessage | null {
	let value: unknown = data;
	if (typeof data === 'string') {
		try {
			value = JSON.parse(data);
		} catch {
			return null;
		}
	}
	if (typeof value !== 'object' || value === null) return null;
	const m = value as { v?: unknown; t?: unknown };
	if (m.v !== SHELL_VERSION) return null;
	if (m.t === 'world') {
		const w = value as Partial<WorldMessage>;
		if (!Array.isArray(w.machines) || !Array.isArray(w.spaces) || !Array.isArray(w.agents) || !Array.isArray(w.shells) || !Array.isArray(w.cos) || typeof w.now !== 'number') return null;
		return value as WorldMessage;
	}
	if (m.t === 'prefs') return value as PrefsMessage;
	if (m.t === 'panel') {
		const p = value as Partial<PanelMessage>;
		if (!(p.pin === null || p.pin === 'dock' || p.pin === 'undock')) return null;
		if (!(p.voice === null || (typeof p.voice === 'object' && typeof p.voice.lineId === 'string' && typeof p.voice.state === 'string'))) return null;
		return value as PanelMessage;
	}
	if (m.t === 'back') return value as BackMessage;
	if (m.t === 'focus') {
		const f = value as Partial<FocusMessage>;
		return f.what === 'list' || f.what === 'find' ? (value as FocusMessage) : null;
	}
	if (m.t === 'step') {
		const s = value as Partial<StepMessage>;
		return (s.by === 1 || s.by === -1) && typeof s.waiting === 'boolean' ? (value as StepMessage) : null;
	}
	if (m.t === 'reply') {
		const r = value as Partial<ReplyMessage> & { code?: unknown; message?: unknown };
		if (typeof r.id !== 'string' || typeof r.ok !== 'boolean') return null;
		if (!r.ok && (typeof r.code !== 'string' || typeof r.message !== 'string')) return null;
		return value as ReplyMessage;
	}
	if (m.t === 'sub') {
		const sm = value as Partial<SubMessage>;
		const h = sm.m as Partial<SubHead> | undefined;
		if (!h || !(h.t === 'sub.snap' || h.t === 'sub.patch' || h.t === 'sub.end') || !('body' in h)) return null;
		return value as SubMessage;
	}
	return null;
}

/** How long a request waits for the app: a new agent can take a while to start on another machine. */
const REQUEST_TIMEOUT_MS = 40_000;

/** The page's end: says it is ready, hands on what the app sends, posts what the reader did, and matches replies. */
export class ShellClient {
	private next = 0;
	/** This document's own, so a reply meant for the page before a reload cannot answer this one's. */
	private readonly page = Math.random().toString(36).slice(2, 8);
	private readonly pending = new Map<string, { resolve: (body: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

	constructor(
		private readonly port: ShellPort,
		private readonly onMessage: (m: Exclude<ShellAppMessage, ReplyMessage>) => void,
		private readonly timeoutMs = REQUEST_TIMEOUT_MS,
	) {
		port.onmessage = (event) => {
			const m = parseShellMessage(event.data);
			if (!m) return;
			if (m.t !== 'reply') return this.onMessage(m);
			const waiting = this.pending.get(m.id);
			if (!waiting) return;
			this.pending.delete(m.id);
			clearTimeout(waiting.timer);
			if (m.ok) waiting.resolve(m.body);
			else waiting.reject(new ShellRequestError(m.code, m.message));
		};
	}

	ready(): void {
		this.post({ v: 1, t: 'ready' });
	}

	post(message: ShellPageMessage): void {
		this.port.postMessage(JSON.stringify(message));
	}

	/** Asks the host through the app; resolves with the answer's body, rejects with a {@link ShellRequestError}. */
	request(body: ShellRequest): Promise<unknown> {
		const id = `s${this.page}-${++this.next}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new ShellRequestError('timeout', 'The app did not answer.'));
			}, this.timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			this.post({ v: 1, t: 'req', id, body });
		});
	}
}
