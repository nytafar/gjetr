// The plugin's native view (`native/surface.ts`: turns, waiting card, queue, prompt box, session bar) on a
// plain page. The plugin's source is imported by path and not changed; `obsidian` resolves to ./obsidian-shim.
//
// Two modes:
// - `?live=1` (the phone app, design 07 F2): an agent's real session from the host, through the app's
//   bridge (bridge.ts, live.ts). The app injects `window.gjetrBridge` for its own origin only.
// - otherwise the fixture (the gallery, F0's preview): a made-up session folded by the plugin's real
//   reducer, and senders that only show what they would do.
import './dom-polyfill';
import type { App } from 'obsidian';
import { Notice } from 'obsidian';
import { NativePaneSurface, type NativePaneSurfaceOptions } from '@plugin/native/surface';
import { emptyTranscript, reduce, type TranscriptState } from '@plugin/agents/claude/transcript';
import { agentFormat } from '@plugin/agents/format';
import { CODEX_VOCABULARY } from '@plugin/agents/codex/vocabulary';
import type { PaneQueue } from '@plugin/native/promptQueue';
import type { SessionChange, SessionHandleOf, SessionModels, SessionModelView } from '@plugin/native/sessionModel';
import type { PromptBoxStyle } from '@plugin/native/composerLook';
import { transcript } from './fixture';
import { BridgeClient, type BridgePort } from './bridge';
import { DraftKeeper } from './draft';
import { hostAnswer, hostVoiceService, loadHostSpeech, type HostSpeech } from './hostVoice';
import { autoRead, readingQueue, readOthers, rememberSpeakers, watchAutoRead } from './autoRead';
import { provideReadAloud, ReadAloud } from '@plugin/readAloud/controller';
import { askSession, HostQueue, LiveSenders, LiveSession, liveModels, loadEarlier, readJob, foldBoxOn, nativeQueueOn } from './live';
import { attachCommands, entryOf, HostCommands } from './commands';
import { renderMarkdownFragment, windows } from './obsidian-shim';
import { imageUrl, Lightbox, placeOf, sessionImages } from './lightbox';
import { imageLabel, type ShownImage } from '@plugin/native/turnRenderer';
import { keepEnd, keepPlace } from './place';
import { applyHostSheet } from '../hostSheet.ts';
import { applyThemeAttrs } from '../theme-attrs.js';
import type { ImageEntry } from '@plugin/native/conversation';

const params = new URLSearchParams(location.search);
const format = agentFormat('claude');

// As much of `App` as the surface reads: device-local storage, the vault's name and config, link opening.
const app = {
	workspace: {
		openLinkText: (link: string) => new Notice(`Would open ${link}`),
		on: () => ({}),
		offref: () => {},
		getLeaf: () => null,
	},
	vault: { getName: () => 'gjetr', getConfig: () => true, on: () => ({}), offref: () => {}, getAbstractFileByPath: () => null, getFiles: () => [] },
	metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => null },
	loadLocalStorage: (key: string) => localStorage.getItem(key),
	saveLocalStorage: (key: string, value: unknown) => (value == null ? localStorage.removeItem(key) : localStorage.setItem(key, String(value))),
} as unknown as App;

/** What both modes give the surface alike: the phone's choices in the plugin's mobile half (`mobile/nativeSurface.ts`). */
const phone = {
	app,
	onStatus: () => undefined,
	combineModelEffort: true,
	sendIcon: 'corner-down-left',
	iconsOnly: true,
	composer: () => ({ boxStyle: (params.get('box') as PromptBoxStyle) ?? 'rounded', readout: 'gauge' as const }),
	returnKey: () => 'auto' as const,
	foldPromptBox: () => foldBoxOn(localStorage),
	autoTrustFolders: () => false,
	presentation: () => 'highlight' as const,
	notify: (message: string) => void new Notice(message),
} satisfies Partial<NativePaneSurfaceOptions>;

const host = document.getElementById('session')!;

/** A setting changed on the settings page is seen at once where the pages share a window, and else when this one is back. */
function followSettings(surface: NativePaneSurface): void {
	const refresh = () => surface.refreshPromptBox();
	window.addEventListener('storage', refresh);
	window.addEventListener('focus', refresh);
	document.addEventListener('visibilitychange', refresh);
}

class FixtureModel implements SessionModelView {
	state: TranscriptState = emptyTranscript();
	path: string | null = '/transcript.jsonl';
	loaded = true;
	agentSession = 's-spike';
	agentStatus: SessionModelView['agentStatus'] = (params.get('status') as SessionModelView['agentStatus']) ?? 'idle';
	blockKind = null;
	connected = true;
	readonly format = format;
	private readonly listeners = new Set<(change: SessionChange) => void>();

	get sessionInfo() {
		return format?.sessionInfo(this.state as never) ?? {};
	}
	claimBlock(): boolean {
		return true;
	}
	on(listener: (change: SessionChange) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	/** A batch of transcript lines, as the tail delivers them. */
	feed(lines: string[]): void {
		const result = reduce(this.state, lines);
		this.state = result.state;
		for (const listener of [...this.listeners]) {
			listener({ changedTurnIds: result.changedTurnIds, removedTurnIds: result.removedTurnIds, reset: false });
		}
	}
}

/** What `/` offers in the gallery. */
const COMMANDS = [
	{ insert: '/release', detail: 'Tag a version, write its notes and publish the packages', scope: 'project', kind: 'command', hint: '<version>' },
	{ insert: '/code-review', detail: 'Review the current diff or a PR for bugs', scope: 'builtin', kind: 'skill', aliases: ['review'] },
	{ insert: '/prose:tighten', detail: 'Cut a text to what it says, in the voice it was written in, without touching quotes', scope: 'plugin', kind: 'skill' },
	{ insert: '/screenshots', detail: 'Take the gallery’s pictures again', scope: 'user', kind: 'skill' },
	{ insert: '/compact', detail: 'Compact the conversation', scope: 'builtin', kind: 'builtin' },
];

async function startFixture(): Promise<void> {
	const model = new FixtureModel();
	const models: SessionModels = {
		acquire: (): SessionHandleOf<SessionModelView> => ({ model, release: () => {} }),
	};
	const surface = new NativePaneSurface({
		...phone,
		identity: { paneId: 't7', mode: 'control', endpointId: 'spike' },
		models,
		sender: {
			send: async (_pane, text) => {
				new Notice(`Sent: ${text}`);
			},
		},
		keySender: { sendKeys: async () => {} },
		// The pickers under the prompt box: a host that takes every change, so their menus open.
		sessionSettings: () => ({
			scopes: ['session'],
			settings: ['model', 'effort', 'mode'],
			midTurn: true,
			setModel: async (_pane, value) => void new Notice(`Model → ${value}`),
			setEffort: async (_pane, value) => void new Notice(`Effort → ${value}`),
			setMode: async (_pane, value) => void new Notice(`Mode → ${value}`),
		}),
		onPromptInput: (input) => attachCommands(app, input, { catalog: () => COMMANDS.map(entryOf) }, localStorage),
		openInTerminal: () => new Notice('Would switch to Terminal'),
		vaultPath: () => '/home/dev/code/gjetr',
	});
	await surface.attach(host);
	followSettings(surface);
	// The whole file first, as a first read; `?stream=1` holds the last lines back and adds them as a tail.
	// `?rounds=N` repeats the session N times, for a long one.
	const TRANSCRIPT = transcript(Number(params.get('rounds')) || 1);
	const hold = params.get('stream') ? 3 : 0;
	model.feed(TRANSCRIPT.slice(0, TRANSCRIPT.length - hold));
	for (const l of TRANSCRIPT.slice(TRANSCRIPT.length - hold)) {
		await new Promise((r) => setTimeout(r, 800));
		model.feed([l]);
	}
}

/** The agent's session from the host, through the app. */
async function startLive(port: BridgePort): Promise<void> {
	const model = new LiveSession({ claude: format!, codex: CODEX_VOCABULARY });
	let restorePosition: (() => void) | undefined;
	let othersDone: ((addr: string, name: string) => void) | undefined;
	// The image viewer (ADR-0018); Back from the app closes it.
	const lightbox = new Lightbox({ overlay: (open) => bridge.post({ v: 1, t: 'overlay', open }) });
	const bridge = new BridgeClient(port, (m) => {
		if (m.t === 'finished') othersDone?.(m.addr, m.name);
		else if (m.t === 'markdown.closed') {
			restorePosition?.();
			restorePosition = undefined;
		} else if (m.t === 'back') {
			if (!windows.back()) lightbox.close();
		} else if (m.t === 'theme') {
			applyThemeAttrs(document.documentElement, m);
			applyHostSheet(document, m.css);
		}
		else model.receive(m);
	});
	windows.changed = (open) => bridge.post({ v: 1, t: 'overlay', open });
	const ask = askSession(bridge, model);
	const senders = new LiveSenders(ask, model);
	model.onResync = () => bridge.post({ v: 1, t: 'resync' });
	model.onJob = (callId) => readJob(ask, callId);
	model.onLoadEarlier = () => {
		loadEarlier(ask, model).catch((error: unknown) => {
			model.receive({ v: 1, t: 'state', phase: model.phase, loadingEarlier: false });
			new Notice(error instanceof Error ? error.message : String(error));
		});
	};
	const models = liveModels(model);
	// The queue (ADR-0010): a prompt written while the agent works waits as a row on the host, which sends it
	// when the turn ends, with this page open or not. Every device shows the same rows.
	// Off in settings: a prompt goes at once, and Claude's own queue holds it while the turn runs.
	const queue = new HostQueue(ask, model, senders, phone.notify, () => nativeQueueOn(localStorage));
	const queues = { queue: () => queue as unknown as PaneQueue };
	const addr = params.get('addr') ?? 'agent';
	const openMarkdownFile = (reference: string) => {
		const sessionKey = model.view?.sessionKey;
		if (!sessionKey) return;
		const position = surface.readingPosition();
		const viewport = host.querySelector<HTMLElement>('.herdr-native-turns');
		const scrollTop = viewport?.scrollTop;
		restorePosition = () => {
			if (model.view?.sessionKey !== sessionKey) return;
			if (position) surface.restoreReadingPosition(position);
			else if (viewport && scrollTop !== undefined) viewport.scrollTop = scrollTop;
		};
		bridge.post({ v: 1, t: 'markdown', sessionKey, reference });
	};
	// Voice (design 12): dictation through Claude Code on the host, and the speech services set up there (read
	// aloud, other transcription), called from the phone. Both are asked for again when the link comes back.
	let speech: HostSpeech | null = null;
	const request = (body: Parameters<typeof bridge.request>[0], timeoutMs?: number) => bridge.request(body, timeoutMs);
	const voice = hostVoiceService({ store: app, request, connected: () => model.connected, speech: () => speech });
	const reader = new ReadAloud(voice, { notify: phone.notify });
	// One queue for this agent's answers and the others': one reading does not cut another off.
	const readings = readingQueue(reader);
	othersDone = readOthers({ mode: () => autoRead(localStorage), answer: (addr) => hostAnswer(request, addr), reader, queue: readings });
	const loadSpeech = () =>
		loadHostSpeech(request).then(
			(s) => {
				speech = s;
				if (s) rememberSpeakers(localStorage, s.speech);
				voice.changed();
			},
			() => undefined,
		);
	// The settings page sets the profiles and the language in the storage this page shares: seen when back.
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible') voice.changed();
	});
	window.addEventListener('storage', (e) => {
		if (e.key?.startsWith('gjetr-voice') || e.key?.startsWith('gjetr-speech')) voice.changed();
	});
	let wasConnected = model.connected;
	if (wasConnected) void loadSpeech();
	model.onEach(() => {
		if (model.connected === wasConnected) return;
		wasConnected = model.connected;
		voice.changed();
		if (wasConnected) void loadSpeech();
	});
	// The session's images (ADR-0018): thumbnails by the URLs the shell serves, and full screen through every
	// image of the turns the page holds.
	const images = {
		imageUrl: (entry: ImageEntry) => imageUrl(model.view?.sessionKey ?? '', entry),
		openImage: (_shown: ShownImage, entry: ImageEntry) => {
			const sessionKey = model.view?.sessionKey ?? '';
			const all = sessionImages(model.state.turns).flatMap((image) => {
				const src = imageUrl(sessionKey, image);
				return src ? [{ src, label: imageLabel(image), entry: image }] : [];
			});
			void lightbox.open(all, placeOf(all.map((image) => image.entry), entry));
		},
	};
	// The surface finds the reader by its app (`readAloudOf`): this exact object.
	const liveApp = { ...app, openMarkdownFile } as App;
	provideReadAloud(liveApp, reader);
	const commands = new HostCommands(ask);
	const surface = new NativePaneSurface({
		...phone,
		voice: () => voice,
		identity: { paneId: addr, mode: 'control', endpointId: 'host' },
		app: liveApp,
		models,
		queues,
		sender: senders,
		keySender: senders,
		responder: senders,
		sessionSettings: () => senders.settings(),
		onPromptInput: (input) => attachCommands(liveApp, input, commands, localStorage),
		openInTerminal: () => bridge.post({ v: 1, t: 'terminal' }),
		vaultPath: () => model.view?.info.cwd ?? '',
		...images,
	});
	await surface.attach(host);
	keepEnd(surface, host);
	followSettings(surface);
	watchAutoRead({ status: () => model.agentStatus, on: (l) => model.onEach(l), draw: () => model.drawNow(), root: host, mode: () => autoRead(localStorage), queue: readings });
	// The prompt box's draft outlives the page (draft.ts): put back now, saved as it changes, and once more
	// right after a send has taken the sent text out of the box.
	const drafts = new DraftKeeper(window.localStorage, params.has('host') ? `${params.get('host')} ${addr}` : addr, surface);
	drafts.restore();
	drafts.watch(window);
	const send = senders.send.bind(senders);
	senders.send = async (...args) => {
		try {
			return await send(...args);
		} finally {
			setTimeout(() => drafts.save(), 0);
		}
	};
	// Until the first snapshot the plugin would say "No session yet." and "No agent in this pane.", which read
	// as errors: a loading line stands in for them (ui.css, `data-loading`). The times go on the root for
	// the app's DevTools: from page start to `ready`, and to the first snapshot.
	const root = document.documentElement;
	const loading = host.appendChild(document.createElement('div'));
	loading.className = 'gj-native-loading';
	loading.setAttribute('role', 'status');
	loading.textContent = 'Loading the session…';
	const showLoading = () => {
		// Which agent this is (`claude-code`, `codex`): the split keyboard's box shows its mark for the model picker (ui.css).
		const agent = model.view?.agent;
		if (agent) root.dataset.agent = agent;
		if (model.loading) root.dataset.loading = '1';
		else delete root.dataset.loading;
		if (model.loaded && !root.dataset.snapshotMs) root.dataset.snapshotMs = String(Math.round(performance.now()));
	};
	model.onRedraw = (drawn, now) => keepPlace(surface, host, drawn, now);
	model.on(showLoading);
	showLoading();
	bridge.ready();
	root.dataset.readyMs = String(Math.round(performance.now()));
}

async function startDocument(port: BridgePort): Promise<void> {
	const body = host.appendChild(document.createElement('article'));
	body.className = 'markdown-rendered markdown-preview-sizer';
	host.classList.add('markdown-preview-view', 'is-readable-line-width', 'gj-markdown-document');
	port.onmessage = ({ data }) => {
		if (typeof data !== 'string') return;
		body.replaceChildren(renderMarkdownFragment(data));
	};
	port.postMessage('ready');
}

const port = (window as unknown as { gjetrBridge?: BridgePort }).gjetrBridge;
const mode = params.has('document') ? startDocument : params.has('live') ? startLive : null;
const start = mode ? (port ? mode(port) : Promise.reject(new Error('This page needs the Gjetr app: the bridge is missing.'))) : startFixture();
start.then(
	() => {
		document.documentElement.dataset.ready = '1';
	},
	(error: unknown) => {
		document.documentElement.dataset.error = String(error);
		console.error(error);
		host.textContent = String(error instanceof Error ? error.message : error);
	},
);
