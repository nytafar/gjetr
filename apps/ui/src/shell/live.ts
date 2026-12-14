// A shell page in the phone app (`?embed=1&live=1`): the lists and settings drawn from the app's `world` and
// `prefs` over the shell bridge instead of the gallery's fixture and localStorage. The gallery's pages ask
// `pick(name)` for a choice and `setPick(name, value)` to make one; in the app those read the app's prefs
// and post a `set`, so the panels and the settings page share the app's one copy of each.
import { fromWorld, type ListData } from './model.ts';
import { NOTIFY_FLAGS, ShellClient, type PrefsMessage, type SetName, type ShellPageMessage, type ShellPort } from './bridge.ts';

export interface Live {
	data: ListData | null;
	prefs: PrefsMessage | null;
	post(m: ShellPageMessage): void;
}

/** The value a page's `pick(name)` reads in the app, as the gallery spells it; undefined: not a pref. */
export function prefValue(prefs: PrefsMessage, name: string): string | undefined {
	if ((NOTIFY_FLAGS as readonly string[]).includes(name)) return prefs[name as (typeof NOTIFY_FLAGS)[number]] ? 'on' : 'off';
	switch (name) {
		case 'notify':
			return prefs.notify ? 'on' : 'off';
		case 'lock':
			return prefs.lock;
		case 'machine':
			return prefs.machine ?? 'all';
		case 'theme':
		case 'scale':
		case 'lines':
		case 'ind':
		case 'density':
		case 'preset':
		case 'viewClaude':
		case 'viewCodex':
		case 'termFont':
		case 'railKeys':
		case 'interface':
		case 'viewEngine':
			return String(prefs[name]);
		default:
			return undefined;
	}
}

const NUMBERS = new Set(['scale', 'termFont', 'railKeys']);

/** What a page's `setPick(name, value)` posts in the app; null for a choice that is the page's own. */
export function setMessage(name: string, value: string): Extract<ShellPageMessage, { t: 'set' }> | null {
	if ((NOTIFY_FLAGS as readonly string[]).includes(name)) return { v: 1, t: 'set', name: name as SetName, value: value !== 'off' };
	switch (name) {
		case 'notify':
			return { v: 1, t: 'set', name, value: value !== 'off' };
		case 'lock':
			return value === 'all' || value === 'hide' ? { v: 1, t: 'set', name, value } : null;
		case 'machine':
			return { v: 1, t: 'set', name, value: value === 'all' ? null : value };
		case 'theme':
		case 'lines':
		case 'ind':
		case 'density':
		case 'preset':
		case 'viewClaude':
		case 'viewCodex':
		case 'interface':
		case 'viewEngine':
			return { v: 1, t: 'set', name, value };
		default:
			return NUMBERS.has(name) ? { v: 1, t: 'set', name: name as SetName, value: Number(value) } : null;
	}
}

/** The same change in the page's copy, so it redraws at once; the app's next `prefs` has the last word. */
export function applySet(prefs: PrefsMessage, m: Extract<ShellPageMessage, { t: 'set' }>): PrefsMessage {
	const next = { ...prefs, [m.name]: m.value } as PrefsMessage;
	if (m.name === 'theme' && m.value !== 'system') next.resolved = m.value as PrefsMessage['resolved'];
	if (m.name === 'notify' && m.value === true) next.muteUntil = null;
	return next;
}

/**
 * Connects to the app's bridge (`window.gjetrBridge`) and calls [onChange] on each message. Null, with the
 * reason on <html data-error>, when the page is not in the app.
 */
export function startLive(onChange: () => void): Live | null {
	const port = (window as unknown as { gjetrBridge?: ShellPort }).gjetrBridge;
	if (!port) {
		document.documentElement.dataset.error = 'no bridge: this page runs inside the phone app';
		return null;
	}
	const live: Live = {
		data: null,
		prefs: null,
		post: (m) => client.post(m),
	};
	const client = new ShellClient(port, (m) => {
		if (m.t === 'world') live.data = fromWorld(m);
		else live.prefs = m;
		onChange();
	});
	client.ready();
	return live;
}
