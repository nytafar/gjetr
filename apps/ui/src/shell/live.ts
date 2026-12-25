// A shell page in the phone app (`?embed=1&live=1`): the lists and settings drawn from the app's `world` and
// `prefs` over the shell bridge instead of the gallery's fixture and localStorage. The gallery's pages ask
// `pick(name)` for a choice and `setPick(name, value)` to make one; in the app those read the app's prefs
// and post a `set`, so the panels and the settings page share the app's one copy of each.
import { fromWorld, type ListData } from './model.ts';
import { NOTIFY_FLAGS, ShellClient, type LiveKind, type PanelMessage, type PrefsMessage, type SetName, type ShellAppMessage, type ShellPageMessage, type ShellPort, type ShellRequest, type WorldMessage } from './bridge.ts';
import { WorkspaceCopy, worldWith } from './workspace.ts';
import { oncePerFrame, type FrameClock } from '../oncePerFrame.ts';
import { FONT_ATTRS, FONT_CHOICES, type FontRole } from '../../../../packages/theme/src/fonts.ts';

/** The font settings by their pref names (`fontUi` …) and the role each is. */
const FONT_PREFS = new Map(Object.entries(FONT_ATTRS).map(([role, a]) => [a.pref, role as FontRole]));

export interface Live {
	data: ListData | null;
	prefs: PrefsMessage | null;
	/** What the frame puts in a panel page (its pin, the call on one of its rows); null until sent, and on other pages. */
	panel: PanelMessage | null;
	/** Set by a page with pages of its own: the app's Back while the page said `depth` above 0. */
	onBack: (() => void) | null;
	post(m: ShellPageMessage): void;
	/** Asks the host through the app (start an agent, act on a row); rejects with a ShellRequestError. */
	request(body: ShellRequest): Promise<unknown>;
}

/** The app's own choices that are on or off, beside what is sent (NOTIFY_FLAGS). */
const APP_FLAGS = ['holdMusic', 'holdMusicWorking', 'oledBlack'] as const;
const isFlag = (name: string): name is (typeof NOTIFY_FLAGS)[number] | (typeof APP_FLAGS)[number] =>
	(NOTIFY_FLAGS as readonly string[]).includes(name) || (APP_FLAGS as readonly string[]).includes(name);

/** The value a page's `pick(name)` reads in the app, as the gallery spells it; undefined: not a pref. */
export function prefValue(prefs: PrefsMessage, name: string): string | undefined {
	if (isFlag(name)) return prefs[name] ? 'on' : 'off';
	switch (name) {
		case 'notify':
			return prefs.notify ? 'on' : 'off';
		case 'lock':
			return prefs.lock;
		case 'machine':
			return prefs.machine ?? 'all';
		case 'oled':
			return prefs.oled ? '1' : '0';
		case 'theme':
		case 'mode':
		case 'dens':
		case 'shape':
		case 'read':
		case 'display':
		case 'displayAxis':
		case 'zen':
		case 'appearance':
		case 'lightTheme':
		case 'darkTheme':
		case 'densityAxis':
		case 'shapeAxis':
		case 'readingSize':
		case 'termColors':
		case 'fontUi':
		case 'fontRead':
		case 'fontMono':
		case 'scale':
		case 'lines':
		case 'ind':
		case 'density':
		case 'preset':
		case 'viewClaude':
		case 'viewCodex':
		case 'termFont':
		case 'railKeys':
		case 'usageSide':
		case 'usageDock':
		case 'usageNote':
		case 'usageDockLayout':
		case 'meter':
		case 'usageDensity':
		case 'usageDetail':
		case 'usageWhich':
		case 'holdStream':
		case 'assist':
		case 'terminalEngine':
		case 'keepAwake':
		case 'filters':
		case 'termKeys':
			return prefs[name] === undefined ? undefined : String(prefs[name]);
		default:
			return undefined;
	}
}

/** The kinds of line the settings page offers a live provider for, in its order, and what it calls each. */
export const LIVE_KINDS: ReadonlyArray<readonly [LiveKind, string]> = [
	['cos', 'Chief of Staff'],
	['codex', 'Codex sessions'],
	['claude', 'Claude Code'],
];

/** One row of the page's "Live provider": the host's choice, what it offers (the choice among them), and whether there is anything to pick. */
export interface LiveRow {
	kind: LiveKind;
	label: string;
	value: string;
	options: string[];
	fixed: boolean;
}

/** The "Live provider" rows from the app's prefs; null while the host offers no choice (the page hides the group). */
export function liveRows(prefs: Pick<PrefsMessage, 'live' | 'liveOptions'>): LiveRow[] | null {
	const live = prefs.live;
	if (!live) return null;
	return LIVE_KINDS.map(([kind, label]) => {
		const value = live[kind];
		const offered = prefs.liveOptions?.[kind] ?? [];
		const options = offered.includes(value) ? [...offered] : [...offered, value];
		return { kind, label, value, options, fixed: options.length < 2 };
	});
}

const NUMBERS = new Set(['scale', 'termFont', 'railKeys']);

/** What a page's `setPick(name, value)` posts in the app; null for a choice that is the page's own. */
export function setMessage(name: string, value: string): Extract<ShellPageMessage, { t: 'set' }> | null {
	if (isFlag(name)) return { v: 1, t: 'set', name, value: value !== 'off' };
	switch (name) {
		case 'notify':
			return { v: 1, t: 'set', name, value: value !== 'off' };
		case 'lock':
			return value === 'all' || value === 'hide' ? { v: 1, t: 'set', name, value } : null;
		case 'assist':
			return value === 'callCos' || value === 'openApp' ? { v: 1, t: 'set', name, value } : null;
		case 'terminalEngine':
			return value === 'ghostty' || value === 'termlib' ? { v: 1, t: 'set', name, value } : null;
		case 'keepAwake':
			return ['off', 'charging', 'on'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'filters':
			return ['auto', 'menus', 'chips'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'termKeys':
			return value === 'text' || value === 'mac' ? { v: 1, t: 'set', name, value } : null;
		case 'holdStream':
			return value.trim() ? { v: 1, t: 'set', name, value: value.trim() } : null;
		case 'machine':
			return { v: 1, t: 'set', name, value: value === 'all' ? null : value };
		case 'appearance':
			return ['auto', 'light', 'dark'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'densityAxis':
			return ['auto', 'compact', 'standard', 'airy'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'shapeAxis':
			return ['auto', 'square', 'soft', 'round'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'displayAxis':
			return ['auto', 'screen', 'ink'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'zen':
			return ['off', 'on'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'readingSize':
			return ['follow', 's', 'm', 'l'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'termColors':
			return ['theme', 'dark', 'light'].includes(value) ? { v: 1, t: 'set', name, value } : null;
		case 'fontUi':
		case 'fontRead':
		case 'fontMono':
			return FONT_CHOICES[FONT_PREFS.get(name)!].some((c) => c.id === value) ? { v: 1, t: 'set', name, value } : null;
		case 'lightTheme':
		case 'darkTheme':
			return /^[a-z][a-z0-9-]{0,39}$/.test(value) ? { v: 1, t: 'set', name, value } : null;
		case 'lines':
		case 'ind':
		case 'density':
		case 'preset':
		case 'viewClaude':
		case 'viewCodex':
		case 'usageSide':
		case 'usageDock':
		case 'usageNote':
		case 'usageDockLayout':
		case 'meter':
		case 'usageDensity':
		case 'usageDetail':
		case 'usageWhich':
			return { v: 1, t: 'set', name, value };
		default:
			return NUMBERS.has(name) ? { v: 1, t: 'set', name: name as SetName, value: Number(value) } : null;
	}
}

/** The same change in the page's copy, so it redraws at once; the app's next `prefs` has the last word. */
export function applySet(prefs: PrefsMessage, m: Extract<ShellPageMessage, { t: 'set' }>): PrefsMessage {
	const next = { ...prefs, [m.name]: m.value } as PrefsMessage;
	if (m.name === 'notify' && m.value === true) next.muteUntil = null;
	// The theme's choices, resolved as far as the page can: auto (the phone's dark mode, its size) and whether a
	// theme has the mode are the app's to say.
	if (m.name === 'appearance' && (m.value === 'light' || m.value === 'dark')) {
		next.mode = m.value;
		next.resolved = m.value === 'dark' ? 'natt' : 'dag';
		next.theme = m.value === 'dark' ? next.darkTheme : next.lightTheme;
		next.oled = m.value === 'dark' && next.oledBlack;
	}
	if ((m.name === 'lightTheme' && next.mode === 'light') || (m.name === 'darkTheme' && next.mode === 'dark')) next.theme = String(m.value);
	if (m.name === 'oledBlack') next.oled = m.value === true && next.mode === 'dark';
	if (m.name === 'densityAxis' && m.value !== 'auto') next.dens = m.value as PrefsMessage['dens'];
	if (m.name === 'shapeAxis' && m.value !== 'auto') next.shape = m.value as PrefsMessage['shape'];
	if (m.name === 'readingSize') next.read = m.value as PrefsMessage['read'];
	if (m.name === 'displayAxis' && m.value !== 'auto') next.display = m.value as PrefsMessage['display'];
	if (m.name === 'zen') next.zen = m.value as PrefsMessage['zen'];
	return next;
}

/**
 * The host's theme as a sheet on the page (`<style id="gj-host-theme">`, the id the app's session view uses
 * too), or none. The text is the app's, built from tables it has checked; it is set as text, never as markup.
 */
export function applyHostSheet(doc: Document, css: string | null | undefined): void {
	const old = doc.getElementById('gj-host-theme');
	if (!css) {
		old?.remove();
		return;
	}
	if (old?.textContent === css) return;
	const style = old ?? doc.createElement('style');
	style.id = 'gj-host-theme';
	style.textContent = css;
	if (!old) doc.head.appendChild(style);
}

/**
 * Connects to the app's bridge (`window.gjetrBridge`) and calls [onChange] when what the page draws has changed:
 * at most once per frame, however many messages came. The kind is then `world` or `prefs` when either is among
 * them (a full draw, which covers the panel too), and `panel` when only the panel moved. Each `focus` and `step`
 * comes as it is, after what waited is drawn; `back` goes to [Live.onBack] instead. Null, with the reason on
 * <html data-error>, when the page is not in the app.
 */
export function startLive(onChange: (kind: Exclude<ShellAppMessage['t'], 'back' | 'sub' | 'reply'>, message?: ShellAppMessage) => void, clock?: FrameClock): Live | null {
	const port = (window as unknown as { gjetrBridge?: ShellPort }).gjetrBridge;
	if (!port) {
		document.documentElement.dataset.error = 'no bridge: this page runs inside the phone app';
		return null;
	}
	const live: Live = {
		data: null,
		prefs: null,
		panel: null,
		onBack: null,
		post: (m) => client.post(m),
		request: (body) => client.request(body),
	};
	// The app's world, and the workspace the page follows itself; the lists are both together.
	let base: WorldMessage | null = null;
	const ws = new WorkspaceCopy();
	let changed: 'world' | 'prefs' | 'panel' | null = null;
	const draw = oncePerFrame(() => {
		const kind = changed;
		changed = null;
		if (kind) onChange(kind);
	}, clock);
	const change = (kind: 'world' | 'prefs' | 'panel') => {
		if (kind !== 'panel' || !changed) changed = kind;
		draw();
	};
	const client = new ShellClient(port, (m) => {
		if (m.t === 'back') return live.onBack?.();
		if (m.t === 'focus' || m.t === 'step') {
			// Both act on the rows as they are drawn.
			draw.flush();
			return onChange(m.t, m);
		}
		if (m.t === 'sub') {
			if (ws.apply(m.m, m.m.body) === 'resync') client.post({ v: 1, t: 'resync' });
			if (!base) return;
			live.data = fromWorld(worldWith(base, ws.view));
			return change('world');
		}
		if (m.t === 'world') {
			base = m;
			live.data = fromWorld(worldWith(m, ws.view));
		} else if (m.t === 'panel') live.panel = m;
		else {
			live.prefs = m;
			applyHostSheet(document, m.hostTheme?.css);
		}
		change(m.t);
	});
	client.ready();
	return live;
}
