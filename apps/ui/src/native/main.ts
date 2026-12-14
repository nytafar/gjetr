// The plugin's native view (`native/surface.ts`: turns, waiting card, queue, prompt box, session bar) on a
// plain page. The plugin's source is imported by path and not changed; `obsidian` resolves to ./obsidian-shim.
// What stands in for the host here: a session model fed from the fixture through the plugin's real reducer,
// and senders that only log.
import './dom-polyfill';
import type { App } from 'obsidian';
import { Notice } from 'obsidian';
import { NativePaneSurface } from '@plugin/native/surface';
import { emptyTranscript, reduce, type TranscriptState } from '@plugin/agents/claude/transcript';
import { agentFormat } from '@plugin/agents/format';
import type { SessionChange, SessionHandleOf, SessionModels, SessionModelView } from '@plugin/native/sessionModel';
import type { PromptBoxStyle } from '@plugin/native/composerLook';
import { transcript } from './fixture';

const params = new URLSearchParams(location.search);
const format = agentFormat('claude');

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

const model = new FixtureModel();
const models: SessionModels = {
	acquire: (): SessionHandleOf<SessionModelView> => ({ model, release: () => {} }),
};

// As much of `App` as the surface reads: device-local storage, the vault's name and config, link opening.
const app = {
	workspace: {
		openLinkText: (link: string) => new Notice(`Would open ${link}`),
		on: () => ({}),
		offref: () => {},
		getLeaf: () => null,
	},
	vault: { getName: () => 'gjetr-live', getConfig: () => true, on: () => ({}), offref: () => {}, getAbstractFileByPath: () => null },
	metadataCache: { getFirstLinkpathDest: () => null, getFileCache: () => null },
	loadLocalStorage: (key: string) => localStorage.getItem(key),
	saveLocalStorage: (key: string, value: unknown) => (value == null ? localStorage.removeItem(key) : localStorage.setItem(key, String(value))),
} as unknown as App;

const host = document.getElementById('session')!;
const surface = new NativePaneSurface({
	app,
	identity: { paneId: 't7', mode: 'control', endpointId: 'spike' },
	onStatus: () => undefined,
	models,
	// The phone's choices in the plugin's mobile half (`mobile/nativeSurface.ts`).
	combineModelEffort: true,
	sendIcon: 'corner-down-left',
	iconsOnly: true,
	composer: () => ({ boxStyle: (params.get('box') as PromptBoxStyle) ?? 'rounded', readout: 'gauge' }),
	returnKey: () => 'auto',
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
	openInTerminal: () => new Notice('Would switch to Terminal'),
	autoTrustFolders: () => false,
	presentation: () => 'highlight',
	vaultPath: () => '/home/dev/code/gjetr-live',
	notify: (message) => new Notice(message),
});

async function start(): Promise<void> {
	await surface.attach(host);
	// The whole file first, as a first read; `?stream=1` holds the last lines back and adds them as a tail.
	// `?rounds=N` repeats the session N times, for a long one.
	const TRANSCRIPT = transcript(Number(params.get('rounds')) || 1);
	const hold = params.get('stream') ? 3 : 0;
	model.feed(TRANSCRIPT.slice(0, TRANSCRIPT.length - hold));
	for (const l of TRANSCRIPT.slice(TRANSCRIPT.length - hold)) {
		await new Promise((r) => setTimeout(r, 800));
		model.feed([l]);
	}
	document.documentElement.dataset.ready = '1';
}

start().catch((error: unknown) => {
	document.documentElement.dataset.error = String(error);
	console.error(error);
});
