// Shared by the gallery pages: the page's choices (query string, remembered), the theme, the gallery's
// own bar, and the pieces more than one page draws: an agent row, the top bar with its voice strip, a switch.
import { THEMES } from '../../../../packages/theme/src/themes.ts';
import { FONT_ATTRS, FONT_DEFAULTS } from '../../../../packages/theme/src/fonts.ts';
import { applyThemeAttrs } from '../theme-attrs.js';
import { agentMark, icon } from './icons.js';
import { applySet, prefValue, setMessage } from '../shell/live.ts';
import { usageChip } from './usageKit.js';
import { USAGE_PREFS } from './usagePrefs.js';

const query = new URLSearchParams(location.search);
// What the app keeps as settings; the gallery remembers them so every page follows the settings page.
const KEEP = ['theme', 'skin', 'prose', 'bar', 'appearance', 'lightTheme', 'darkTheme', 'oledBlack', 'densityAxis', 'shapeAxis', 'displayAxis', 'readingSize', 'termColors', 'fontUi', 'fontRead', 'fontMono', 'alt', 'oled', 'dial', 'dens', 'shape', 'read', 'display', 'zen', 'fx', 'ui', 'mono', 'ind', 'density', 'lines', 'notify', 'scale', 'preset', 'machine', ...USAGE_PREFS.map((p) => p.id)];

/**
 * Inside the phone app (`?live=1`) the choices are the app's: `pick` reads its prefs and `setPick` posts a
 * `set` to it (src/shell/live.ts). Null in the gallery.
 */
let live = null;
export function useLive(l) {
	live = l;
}

/** A choice: from the query string, else what was last picked (a setting), else the default. */
export function pick(name, fallback) {
	if (live?.prefs) {
		const v = prefValue(live.prefs, name);
		if (v !== undefined) return v;
	}
	const fromQuery = query.get(name);
	if (fromQuery !== null) return fromQuery;
	if (KEEP.includes(name)) {
		try {
			return localStorage.getItem(`gj.${name}`) ?? fallback;
		} catch {
			return fallback;
		}
	}
	return fallback;
}

export function setPick(name, value) {
	if (live?.prefs) {
		const m = setMessage(name, value);
		if (m) {
			live.prefs = applySet(live.prefs, m);
			live.post(m);
			return;
		}
	}
	query.set(name, value);
	if (KEEP.includes(name)) {
		try {
			localStorage.setItem(`gj.${name}`, value);
		} catch {
			/* a file:// page may have no storage */
		}
	}
	try {
		history.replaceState(null, '', `${location.pathname}?${query}`);
	} catch {
		/* a page opened from a file in a sandboxed viewer may not rewrite its address; the choice still holds */
	}
}

/** The page runs inside the phone app's WebView (`?embed=1`, set on <html> before the first paint). */
export const embedded = () => document.documentElement.dataset.embed === '1';

export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * The theme on <html> (ADR-0016). In the app, the app says what applies, resolved: it knows the device's dark
 * mode and whether it is a tablet (`prefs.theme`, `mode`, `oled`, `dens`, `shape`, `read`; `resolved` is the
 * older natt/dag). In the gallery it is the bar's choices: `theme` is still the day and night switch, and
 * `skin` names the theme. Returns `natt` or `dag`, the mode in the gallery's words.
 */
export function applyTheme() {
	const root = document.documentElement;
	const p = live?.prefs;
	const chosen = pick('theme', 'natt');
	// The app's session view gets no prefs: its address names the theme and the mode (`?theme=<id>&mode=`).
	// The gallery's own `theme` is one of the three old values, and its theme is in `skin`.
	const named = !['natt', 'dag', 'system'].includes(chosen);
	const mode = p
		? (p.mode ?? (p.resolved === 'dag' ? 'light' : 'dark'))
		: named
			? query.get('mode') === 'light' ? 'light' : 'dark'
			: (chosen === 'system' ? matchMedia('(prefers-color-scheme: light)').matches : chosen === 'dag') ? 'light' : 'dark';
	// The fonts are settings apart from the theme, with nothing to resolve: the app's prefs, else the address
	// (the session view's) or the gallery's last pick.
	const fonts = Object.fromEntries(Object.entries(FONT_ATTRS).map(([role, a]) => [a.attr, (p ? p[a.pref] : pick(a.pref, undefined)) ?? FONT_DEFAULTS[role]]));
	if (p) applyThemeAttrs(root, { theme: p.theme ?? 'default', mode, oled: !!p.oled, dens: p.dens ?? 'standard', shape: p.shape ?? 'soft', read: p.read ?? 'follow', display: p.display ?? 'screen', zen: p.zen ?? 'off', ...fonts });
	else applyThemeAttrs(root, { theme: named ? chosen : pick('skin', 'default'), mode, oled: pick('oled', '0'), dens: pick('dens', 'standard'), shape: pick('shape', 'soft'), read: pick('read', 'follow'), display: pick('display', 'screen'), zen: pick('zen', 'off'), ...fonts });
	if (pick('fx', '1') === '0') root.dataset.fx = '0';
	else delete root.dataset.fx;
	const theme = mode === 'light' ? 'dag' : 'natt';
	// Text scale: every size is rem, so one number on the root carries (the app sets the WebView's text zoom).
	root.style.fontSize = pick('scale', '100') === '100' ? '' : `${pick('scale', '100')}%`;
	applyLab();
	// The plugin's sheet keys a few rules on Obsidian's body classes.
	document.body.classList.toggle('theme-dark', theme !== 'dag');
	document.body.classList.toggle('theme-light', theme === 'dag');
	return theme;
}

/** The design lab's alternatives (issue #44): ids and names. `none` is the gallery as it is. */
export const ALTS = [['none', 'today'], ['a', 'A · Grid'], ['b', 'B · Rule'], ['c', 'C · Paper'], ['d', 'D · Dial']];
/** The axes (ADR-0016): the query name, the default (which is left off <html>), and the steps. */
export const AXES = [
	['dens', 'standard', [['compact', 'compact'], ['standard', 'standard'], ['airy', 'airy']], 'density'],
	['shape', 'soft', [['square', 'square'], ['soft', 'soft'], ['round', 'round']], 'shape'],
	['read', 'follow', [['follow', 'follows density'], ['s', '14'], ['m', '16'], ['l', '18']], 'reading'],
	['fx', '1', [['1', 'spring'], ['0', 'off']], 'motion'],
];
/** The font candidates (ADR-0014): id → CSS family. Loaded from fonts/fonts.css when the fonts were fetched. */
export const UI_FONTS = [['geist', 'Geist'], ['adwaita', 'Adwaita Sans'], ['inter', 'Inter'], ['plex', 'IBM Plex Sans'], ['atkinson', 'Atkinson Hyperlegible Next'], ['dm', 'DM Sans'], ['work', 'Work Sans'], ['space', 'Space Grotesk']];
/** Serifs for the native view's prose (the lab's `prose` choice). */
export const READ_FONTS = [['source', 'Source Serif 4'], ['literata', 'Literata'], ['newsreader', 'Newsreader']];
export const MONO_FONTS = [['geist', 'Geist Mono'], ['jetbrains', 'JetBrains Mono'], ['adwaita', 'Adwaita Mono'], ['plex', 'IBM Plex Mono'], ['atkinson', 'Atkinson Hyperlegible Mono'], ['iosevka', 'Iosevka'], ['commit', 'Commit Mono']];
/** Is the lab's sheet on this page (not in the app's bundle)? */
const hasLab = () => !!document.querySelector('link[href="alts.css"]');

/** The lab's own choices on <html>: an alternative (`data-alt`, with D's dials) and a font picked over the theme's. */
function applyLab() {
	const root = document.documentElement;
	if (!hasLab()) return;
	const alt = pick('alt', 'none');
	if (alt === 'none') delete root.dataset.alt;
	else root.dataset.alt = alt;
	if (alt === 'd' && pick('dial', 'default') !== 'default') root.dataset.dial = pick('dial', 'default');
	else delete root.dataset.dial;
	const font = (list, id) => list.find(([k]) => k === id)?.[1];
	const ui = font(UI_FONTS, pick('ui', ''));
	const mono = font(MONO_FONTS, pick('mono', ''));
	if (ui) root.style.setProperty('--gj-font-ui', `'${ui}', system-ui, sans-serif`);
	else root.style.removeProperty('--gj-font-ui');
	const prose = font(READ_FONTS, pick('prose', ''));
	if (prose) root.style.setProperty('--gj-font-read', `'${prose}', Georgia, serif`);
	else root.style.removeProperty('--gj-font-read');
	if (mono) root.style.setProperty('--gj-font-mono', `'${mono}', ui-monospace, monospace`);
	else root.style.removeProperty('--gj-font-mono');
}

/** The themes the bar offers: id, name, and the modes each has. From packages/theme, at build time. */
export const SKINS = [...THEMES.map((t) => [t.id, t.name, [t.dark ? 'dark' : '', t.light ? 'light' : ''].filter(Boolean)]), ...(globalThis.__gjHostTheme ? [[globalThis.__gjHostTheme.id, globalThis.__gjHostTheme.name, globalThis.__gjHostTheme.modes]] : [])];

/** The theme's choices in one line, for the folded bar. */
const themeSummary = () =>
	[SKINS.find(([id]) => id === pick('skin', 'default'))?.[1] ?? pick('skin', 'default'), pick('oled', '0') === '1' ? 'oled' : '', pick('dens', 'standard'), pick('shape', 'soft'), pick('read', 'follow') === 'follow' ? '' : `read ${pick('read', 'follow')}`, pick('alt', 'none') === 'none' ? '' : `lab ${pick('alt', 'none')}`].filter(Boolean).join(' · ');

/** The theme's rows in the gallery's bar, and the lab's alternative where its sheet is on the page. */
const themeChoices = () => [
	{ name: 'skin', label: 'theme', options: SKINS.map(([id, name, modes]) => [id, modes.length === 2 ? name : `${name} (${modes[0]})`]), value: () => pick('skin', 'default') },
	{ name: 'oled', label: 'oled black', options: [['0', 'off'], ['1', 'on (dark only)']], value: () => pick('oled', '0') },
	...AXES.map(([name, def, options, label]) => ({ name, label, options, value: () => pick(name, def) })),
	...(hasLab()
		? [
				{ name: 'alt', label: 'lab', options: ALTS.map(([v, t]) => [v, v === 'none' ? 'off' : t]), value: () => pick('alt', 'none') },
				...(pick('alt', 'none') === 'd' ? [{ name: 'dial', label: 'dials', options: [['default', 'default'], ['tight', 'tight'], ['airy', 'airy'], ['square', 'square']], value: () => pick('dial', 'default') }] : []),
			]
		: []),
];

/**
 * The gallery's bar: back, the page's name, the theme, and one row of tabs per choice the page offers.
 * `choices`: [{ name, label, options: [[value, text]], value }]. `onChange` redraws the page.
 */
export function galleryBar(title, choices, onChange) {
	const el = document.getElementById('gal');
	// Inside the phone app (`?embed=1`) the page is the design itself: no bar, only the theme.
	if (embedded()) {
		el.remove();
		applyTheme();
		return;
	}
	const row = (c) =>
		`<div class="gal-row"><span class="gal-label">${esc(c.label)}</span>` +
		c.options.map(([value, text]) => `<button class="gal-tab" data-choice="${c.name}" data-value="${value}" aria-pressed="${String(c.value() === value)}">${esc(text)}</button>`).join('') +
		'</div>';
	const draw = () => {
		const theme = applyTheme();
		const open = pick('bar', '0') === '1';
		el.innerHTML =
			`<div class="gal-row"><a href="index.html">← gallery</a><span class="gal-title">${esc(title)}</span>` +
			`<button class="gal-tab" data-theme-toggle>${theme === 'dag' ? 'day ☀' : 'night ☾'}</button></div>` +
			// The theme's rows fold away: they are on every page, and on a phone they would fill the screen.
			`<div class="gal-row"><button class="gal-tab" data-fold aria-expanded="${open}">theme ${open ? '▾' : '▸'}</button><span class="gal-label">${esc(themeSummary())}</span></div>` +
			[...(open ? themeChoices() : []), ...choices].map(row).join('');
	};
	el.className = 'gal';
	el.addEventListener('click', (e) => {
		const t = e.target.closest('button');
		if (!t) return;
		if (t.dataset.fold !== undefined) setPick('bar', pick('bar', '0') === '1' ? '0' : '1');
		else if (t.dataset.themeToggle !== undefined) setPick('theme', applyTheme() === 'dag' ? 'natt' : 'dag');
		else if (t.dataset.choice) setPick(t.dataset.choice, t.dataset.value);
		draw();
		onChange?.();
	});
	draw();
	return draw;
}

/** The two row choices that are settings in the app: the row and settings pages make them, the lists follow. */
export const rowChoices = () => [
	{ name: 'ind', label: 'indicator', options: [['ring', 'ring'], ['dot', 'dot'], ['edge', 'edge'], ['tag', 'tag']], value: () => pick('ind', 'ring') },
	{ name: 'density', label: 'density', options: [['roomy', 'roomy'], ['tight', 'compact']], value: () => pick('density', 'roomy') },
];

export function fmtAge(min) {
	if (min === null || min === undefined) return '';
	if (min < 1) return 'now';
	if (min < 60) return `${min} m`;
	if (min < 1440) return `${Math.round(min / 60)} h`;
	return `${Math.round(min / 1440)} d`;
}

const TAG = { blocked: 'Waiting', done: 'Done', working: 'Working', error: 'Error', idle: '' };

/** Where an agent is, for the second line. */
export function whereOf(agent) {
	if (agent.note) return agent.note;
	if (agent.where) return agent.where;
	if (agent.space) return agent.tab ? `${agent.space} · ${agent.tab}` : agent.space;
	return agent.cwd;
}

function avatar(agent) {
	return (
		`<span class="gj-avatar">${agentMark(agent.agent)}` +
		'<svg class="gj-ring" viewBox="0 0 40 40" aria-hidden="true"><circle class="gj-ring-track" cx="20" cy="20" r="18"/><circle class="gj-ring-arc" cx="20" cy="20" r="18" pathLength="100"/></svg>' +
		'<span class="gj-dot"></span></span>'
	);
}

/** Only the agent's mark in its state (ring, dot…): the top bar, a notification, a settings tile. */
export const ringAvatar = (agent) =>
	`<span class="gj-row" data-state="${agent.state}"${agent.progress ? ` data-progress style="--p:${(agent.progress[0] / agent.progress[1]).toFixed(3)}"` : ''}>${avatar(agent)}</span>`;

/**
 * One agent row. `opts.machine`: show the machine (only under all machines). `opts.child`: drawn under its
 * parent. `opts.parentName`: the parent is elsewhere in the list, so name it. `opts.where`: false leaves the
 * place out (the workspace, where the tree already says it). `opts.badge`: HTML before the tags (a usage badge).
 */
export function row(agent, opts = {}) {
	const state = agent.state;
	const p = agent.progress ? agent.progress[0] / agent.progress[1] : null;
	let sub;
	if (agent.offline) sub = `${icon('wifi-off', 'xs')}<span>unreachable · last seen ${fmtAge(agent.min)} ago</span>`;
	else if (state === 'blocked') sub = `${icon(agent.kind === 'question' ? 'circle-help' : 'shield-alert', 'xs')}<span>${esc(agent.msg)}</span>`;
	else if (state === 'error') sub = `${icon('triangle-alert', 'xs')}<span>${esc(agent.msg)}</span>`;
	else {
		const parts = [];
		if (state === 'working' && agent.progress) parts.push(`${agent.progress[0]}/${agent.progress[1]}`);
		if (state === 'working' && agent.msg) parts.push(agent.msg);
		if (opts.parentName) parts.push(`↳ ${opts.parentName}`);
		if (!(state === 'working' && agent.msg)) parts.push(opts.where === false ? (opts.fallback ?? '') : whereOf(agent));
		const text = parts.filter(Boolean).join(' · ');
		// Nothing to say under the name (the workspace's quiet rows): no line, and the name takes the room.
		sub = text ? `<span>${esc(text)}</span>` : '';
	}
	const tag = agent.offline ? '' : state === 'working' && agent.progress ? `${agent.progress[0]}/${agent.progress[1]}` : TAG[state];
	const meta =
		(tag ? `<span class="gj-tag">${tag}</span>` : '') +
		(opts.badge ?? '') +
		(opts.machine ? `<span class="gj-machine">${esc(agent.machine)}</span>` : '') +
		(agent.pinned && !agent.cos ? icon('pin', 'xs') : '');
	const attrs =
		`data-state="${agent.offline ? 'idle' : state}" data-addr="${esc(agent.addr ?? '')}"` +
		(agent.key ? ` data-key="${esc(agent.key)}"` : '') +
		(opts.selected ? ' data-selected' : '') +
		(p !== null && !agent.offline ? ` data-progress style="--p:${p.toFixed(3)}"` : '') +
		(agent.offline ? ' data-offline' : '') +
		(sub ? '' : ' data-nosub') +
		(opts.child ? ' data-child' : '');
	return (
		`<button class="gj-row" ${attrs}>` +
		(opts.child ? icon('corner-down-right', 'xs', 'gj-child-mark') : '') +
		avatar(agent) +
		'<span class="gj-row-main">' +
		`<span class="gj-row-name">${esc(agent.name)}</span>` +
		`<span class="gj-row-time">${agent.offline ? '' : fmtAge(agent.min)}</span>` +
		(sub ? `<span class="gj-row-sub">${sub}</span>` : '') +
		`<span class="gj-row-meta">${meta}</span>` +
		'</span>' +
		(p !== null && !agent.offline ? '<span class="gj-progress"></span>' : '') +
		'</button>'
	);
}

/** Counts of what waits, for a header or the bar: blocked (and errors) first, then done and unseen. */
export function counts(agents) {
	const live = agents.filter((x) => !x.offline);
	const blocked = live.filter((x) => x.state === 'blocked' || x.state === 'error').length;
	const done = live.filter((x) => x.state === 'done').length;
	return (blocked ? `<span class="gj-n" data-state="blocked">${blocked}</span>` : '') + (done ? `<span class="gj-n" data-state="done">${done}</span>` : '');
}

// Voice ----------------------------------------------------------------------------------------------
// The strip is for voice in general. Today that is the live call; reading aloud and dictation come later
// and use the same strip, so a voice session is { mode, state, line, time, caption } and not "the call".
const VOICE_WORD = {
	ringing: 'Ringing…', listening: 'Listening', speaking: 'Speaking', muted: 'Muted', hold: 'On hold',
	reading: 'Reading aloud', paused: 'Paused', dictating: 'Dictating', parked: 'Parked',
};
/** Five bars that move while someone speaks or is heard, and stand still otherwise. */
const LEVELS = '<span class="gj-levels" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>';
const VOICE_LEAD = { ringing: 'phone', hold: 'pause', paused: 'pause', reading: 'volume-2', dictating: 'mic' };
const lead = (state) => (VOICE_LEAD[state] ? icon(VOICE_LEAD[state], 's') : LEVELS);
const stripBtn = (label, ico, attrs = '') => `<button class="gj-iconbtn" aria-label="${label}"${attrs}>${icon(ico, 's')}</button>`;
const endBtn = (label = 'Hang up', ico = 'phone-off') => `<button class="gj-end" aria-label="${label}">${icon(ico, 'xs')}</button>`;

/**
 * The voice strip: what is on the line, its state, the time and the controls, each always in the same
 * place. `voice.elsewhere`: the line is not what the middle shows, so the strip is also the way to it.
 * One strip, two places: over a pane's bar (the default), or as the row of the line it is on (`opts.row`,
 * that line's entry: a Chief of Staff's spot in the docked agents panel, #10). The row leads with the line's
 * own avatar, puts the state and time under its name, and keeps the last thing said inside it. Either way a
 * tap on the line (`.gj-strip-id`) unfolds the conversation, and the buttons are the same.
 */
export function voiceStrip(voice, opts = {}) {
	const { mode = 'call', state, line, time = '', caption = '', elsewhere = false } = voice;
	let controls;
	if (mode === 'call') {
		const off = state === 'ringing' ? ' disabled' : '';
		controls =
			stripBtn(state === 'muted' ? 'Unmute' : 'Mute', state === 'muted' ? 'mic-off' : 'mic', ` data-mute${off} aria-pressed="${String(state === 'muted')}"`) +
			stripBtn(state === 'hold' ? 'Resume' : 'Hold', state === 'hold' ? 'play' : 'pause', ` data-hold${off} aria-pressed="${String(state === 'hold')}"`) +
			endBtn();
	} else if (mode === 'read') {
		controls = stripBtn(state === 'paused' ? 'Resume' : 'Pause', state === 'paused' ? 'play' : 'pause') + endBtn('Stop reading', 'x');
	} else controls = endBtn('Done dictating', 'check');
	const label = elsewhere ? `Go to ${esc(line)}` : 'Open the call screen';
	const go = elsewhere ? icon('chevron-right', 'xs', 'gj-strip-go') : '';
	if (opts.row) {
		return (
			`<div class="gj-strip" data-place="row" data-voice="${mode}" data-state="${state}">` +
			`<button class="gj-strip-id" aria-label="${label}">${ringAvatar(opts.row)}` +
			`<span class="gj-strip-t"><span class="gj-strip-line">${esc(line)}${go}</span>` +
			`<span class="gj-strip-sub"><i class="gj-strip-live"></i><span class="gj-strip-state">${VOICE_WORD[state]}</span>${time ? ` · <span class="gj-strip-time">${time}</span>` : ''}</span></span>` +
			`</button>${controls}` +
			(caption ? `<p class="gj-caption" data-strip>${caption}</p>` : '') +
			'</div>'
		);
	}
	return (
		`<div class="gj-strip" data-voice="${mode}" data-state="${state}">` +
		`<button class="gj-strip-id" aria-label="${label}">${lead(state)}` +
		`<span class="gj-strip-line">${esc(line)}</span><span class="gj-strip-state">${VOICE_WORD[state]}</span>` +
		go +
		`</button><span class="gj-strip-time">${time}</span>${controls}</div>` +
		(caption ? `<div class="gj-caption" data-strip>${caption}</div>` : '')
	);
}

/**
 * The top bar. `lines`: 'two' (the default: voice has its own strip above the bar) or 'one' (the setting:
 * voice is a pill in the bar). `view`: what the middle shows now; the toggle shows the other.
 * `voice`: null, or the voice session (see voiceStrip). `usage`: the usage entry's kind (usageKit's usageChip),
 * or off. `files`: how many Markdown and HTML files the conversation links (the reader, pending), or 0.
 */
export function topBar({ agent, lines = 'two', view = 'native', voice = null, waiting = '', usage = 'off', files = 0 }) {
	const ring = ringAvatar(agent);
	const where = agent.cos ? agent.note : `${agent.machine} · ${whereOf(agent)}`;
	const id =
		`<span class="gj-bar-id" data-ind="ring">${ring}` +
		`<span class="gj-bar-titles"><span class="gj-bar-title">${esc(agent.name)}</span><span class="gj-bar-sub">${esc(where)}</span></span></span>`;
	// The Chief of Staff has no terminal to switch to.
	const toggle = agent.cos
		? ''
		: `<button class="gj-iconbtn" data-toggle-view aria-label="${view === 'native' ? 'Show the terminal' : 'Show the native view'}">${icon(view === 'native' ? 'square-terminal' : 'message-square-text')}</button>`;
	const pill = waiting ? `<button class="gj-waiting" aria-label="Open agents">${waiting}</button>` : '';
	const callEntry = `<button class="gj-callbtn" aria-label="Call">${icon('phone', 's')}</button>`;
	const extra =
		(files ? `<button class="gj-iconbtn gj-filesbtn" aria-label="Files from the conversation">${icon('file-text')}<small>${files}</small></button>` : '') + usageChip(usage);

	if (lines === 'two') return `${voice ? voiceStrip(voice) : ''}<div class="gj-bar">${id}${pill}${extra}${toggle}${voice ? '' : callEntry}</div>`;

	// One line: the pill holds the state (tap: mute), the time (tap: the call screen) and the way out.
	const voicePart = voice
		? `<span class="gj-callpill" data-voice="${voice.mode ?? 'call'}" data-state="${voice.state}">${voice.state === 'muted' ? icon('mic-off', 's') : lead(voice.state)}<span>${voice.state === 'ringing' || voice.state === 'hold' ? VOICE_WORD[voice.state].replace('…', '') : voice.time}</span>${endBtn()}</span>`
		: callEntry;
	return `<div class="gj-bar">${id}${pill}${extra}${toggle}${voicePart}</div>` + (voice?.caption ? `<div class="gj-caption">${voice.caption}</div>` : '');
}

/** A switch. Pages flip it themselves (a click on `[data-switch]`). */
export const toggleSwitch = (on, label, name = '') =>
	`<button class="gj-switch" role="switch" aria-checked="${String(Boolean(on))}" aria-label="${esc(label)}" data-switch="${name}"><i></i></button>`;
