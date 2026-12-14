// Shared by the gallery pages: the page's choices (query string, remembered), the theme, the gallery's
// own bar, and the two pieces every page draws: an agent row and the top bar.
import { agentMark, icon } from './icons.js';

const query = new URLSearchParams(location.search);
const KEEP = ['theme', 'ind', 'density'];

/** A choice: from the query string, else what was last picked (theme, indicator, density), else the default. */
export function pick(name, fallback) {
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
	query.set(name, value);
	if (KEEP.includes(name)) {
		try {
			localStorage.setItem(`gj.${name}`, value);
		} catch {
			/* a file:// page may have no storage */
		}
	}
	history.replaceState(null, '', `${location.pathname}?${query}`);
}

/** The page runs inside the phone app's WebView (`?embed=1`, set on <html> before the first paint). */
export const embedded = () => document.documentElement.dataset.embed === '1';

export const esc =(s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function applyTheme() {
	const theme = pick('theme', 'natt');
	document.documentElement.dataset.theme = theme;
	// The plugin's sheet keys a few rules on Obsidian's body classes.
	document.body.classList.toggle('theme-dark', theme !== 'dag');
	document.body.classList.toggle('theme-light', theme === 'dag');
	return theme;
}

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
	const draw = () => {
		const theme = applyTheme();
		el.innerHTML =
			`<div class="gal-row"><a href="index.html">← galleri</a><span class="gal-title">${esc(title)}</span>` +
			`<button class="gal-tab" data-theme-toggle>${theme === 'dag' ? 'dag ☀' : 'natt ☾'}</button></div>` +
			choices
				.map(
					(c) =>
						`<div class="gal-row"><span class="gal-label">${esc(c.label)}</span>` +
						c.options
							.map(([value, text]) => `<button class="gal-tab" data-choice="${c.name}" data-value="${value}" aria-pressed="${String(c.value() === value)}">${esc(text)}</button>`)
							.join('') +
						'</div>',
				)
				.join('');
	};
	el.className = 'gal';
	el.addEventListener('click', (e) => {
		const t = e.target.closest('button');
		if (!t) return;
		if (t.dataset.themeToggle !== undefined) setPick('theme', pick('theme', 'natt') === 'dag' ? 'natt' : 'dag');
		else if (t.dataset.choice) setPick(t.dataset.choice, t.dataset.value);
		draw();
		onChange?.();
	});
	draw();
}

/** The two choices the row page makes and the list pages follow. */
export const rowChoices = () => [
	{ name: 'ind', label: 'tilstand', options: [['ring', 'ring'], ['dot', 'prikk'], ['edge', 'kant'], ['tag', 'merke']], value: () => pick('ind', 'ring') },
	{ name: 'density', label: 'tetthet', options: [['roomy', 'romslig'], ['tight', 'tett']], value: () => pick('density', 'roomy') },
];

export function fmtAge(min) {
	if (min < 1) return 'nå';
	if (min < 60) return `${min} m`;
	if (min < 1440) return `${Math.round(min / 60)} t`;
	return `${Math.round(min / 1440)} d`;
}

const TAG = { blocked: 'Venter', done: 'Ferdig', working: 'Jobber', error: 'Feil', idle: '' };

/** Where an agent is, for the second line. */
export function whereOf(agent) {
	if (agent.note) return agent.note;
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

/**
 * One agent row. `opts.machine`: show the machine (only under all machines). `opts.child`: drawn under its
 * parent. `opts.parentName`: the parent is elsewhere in the list, so name it. `opts.where`: false leaves the
 * place out (the workspace, where the tree already says it).
 */
export function row(agent, opts = {}) {
	const state = agent.state;
	const p = agent.progress ? agent.progress[0] / agent.progress[1] : null;
	let sub;
	if (agent.offline) sub = `${icon('wifi-off', 'xs')}<span>utilgjengelig · sist sett ${fmtAge(agent.min)}</span>`;
	else if (state === 'blocked') sub = `${icon(agent.kind === 'question' ? 'circle-help' : 'shield-alert', 'xs')}<span>${esc(agent.msg)}</span>`;
	else if (state === 'error') sub = `${icon('triangle-alert', 'xs')}<span>${esc(agent.msg)}</span>`;
	else {
		const parts = [];
		if (state === 'working' && agent.progress) parts.push(`${agent.progress[0]}/${agent.progress[1]}`);
		if (state === 'working' && agent.msg) parts.push(agent.msg);
		if (opts.parentName) parts.push(`↳ ${opts.parentName}`);
		if (!(state === 'working' && agent.msg)) parts.push(opts.where === false ? (opts.fallback ?? '') : whereOf(agent));
		sub = `<span>${esc(parts.filter(Boolean).join(' · '))}</span>`;
	}
	const tag = agent.offline ? '' : state === 'working' && agent.progress ? `${agent.progress[0]}/${agent.progress[1]}` : TAG[state];
	const meta =
		(tag ? `<span class="gj-tag">${tag}</span>` : '') +
		(opts.machine ? `<span class="gj-machine">${esc(agent.machine)}</span>` : '') +
		(agent.pinned && !agent.cos ? icon('pin', 'xs') : '');
	const attrs =
		`data-state="${agent.offline ? 'idle' : state}" data-addr="${esc(agent.addr)}"` +
		(p !== null && !agent.offline ? ` data-progress style="--p:${p.toFixed(3)}"` : '') +
		(agent.offline ? ' data-offline' : '') +
		(opts.child ? ' data-child' : '');
	return (
		`<button class="gj-row" ${attrs}>` +
		(opts.child ? icon('corner-down-right', 'xs', 'gj-child-mark') : '') +
		avatar(agent) +
		'<span class="gj-row-main">' +
		`<span class="gj-row-name">${esc(agent.name)}</span>` +
		`<span class="gj-row-time">${agent.offline ? '' : fmtAge(agent.min)}</span>` +
		`<span class="gj-row-sub">${sub}</span>` +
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

// In the one-line bar the pill is short (the name of the line is in the caption and on the call screen);
// the strip of the two-line bar has room for it.
const CALL_TEXT = { ringing: 'Ringer', live: '02:14', muted: '02:14', parked: 'Parkert' };
const STRIP_TEXT = { ringing: 'Ringer CoS …', live: 'CoS · 02:14', muted: 'CoS · 02:14 · dempet', parked: 'Parkert · venter på design runde 1' };
const CALL_ICON = { ringing: 'phone', live: 'audio-lines', muted: 'mic-off', parked: 'pause' };
export const CAPTION = '<b>CoS:</b> Tre venter på deg. Den første er en tillatelse i gjetr-live.';

/**
 * The top bar. `variant`: 'one' (one bar, the call lives in it), 'two' (the call has its own strip above),
 * 'edge' (one bar, and what waits sits on the screen's edge). `view`: what the middle shows now; the
 * toggle shows the other. `call`: null | ringing | live | muted | parked.
 */
export function topBar({ agent, variant = 'one', view = 'native', call = null, waiting = '', caption = false }) {
	const id =
		`<span class="gj-bar-id" data-ind="ring"><span class="gj-row" data-state="${agent.state}"${agent.progress ? ` data-progress style="--p:${(agent.progress[0] / agent.progress[1]).toFixed(3)}"` : ''}>${avatar(agent)}</span>` +
		`<span class="gj-bar-titles"><span class="gj-bar-title">${esc(agent.name)}</span><span class="gj-bar-sub">${esc(`${agent.machine} · ${whereOf(agent)}`)}</span></span></span>`;
	const toggle = `<button class="gj-iconbtn" data-toggle-view aria-label="${view === 'native' ? 'Vis terminalen' : 'Vis native visning'}">${icon(view === 'native' ? 'square-terminal' : 'message-square-text')}</button>`;
	const waitingPill = waiting && variant !== 'edge' ? `<button class="gj-waiting" aria-label="Åpne agentene">${waiting}</button>` : '';
	const callEntry = `<button class="gj-callbtn" aria-label="Ring">${icon('phone', 's')}</button>`;

	if (variant === 'two') {
		const strip = call
			? `<div class="gj-strip" data-call="${call}">${icon(CALL_ICON[call] === 'mic-off' ? 'audio-lines' : CALL_ICON[call], 's')}<span class="gj-strip-line">${STRIP_TEXT[call]}</span>` +
				(call === 'parked'
					? `<button class="gj-iconbtn" aria-label="Snakk nå">${icon('mic', 's')}</button>`
					: `<button class="gj-iconbtn gj-mute" aria-label="Demp">${icon(call === 'muted' ? 'mic-off' : 'mic', 's')}</button><button class="gj-iconbtn" aria-label="Vent">${icon('pause', 's')}</button>`) +
				`<button class="gj-end" aria-label="Legg på">${icon('phone-off', 'xs')}</button></div>` +
				(caption ? `<div class="gj-caption">${CAPTION}</div>` : '')
			: '';
		return `${strip}<div class="gj-bar">${id}${waitingPill}${toggle}${call ? '' : callEntry}</div>`;
	}

	const callPart = call
		? `<span class="gj-callpill" data-call="${call}">${icon(CALL_ICON[call], 's')}<span>${CALL_TEXT[call]}</span><button class="gj-end" aria-label="Legg på">${icon('phone-off', 'xs')}</button></span>`
		: callEntry;
	return `<div class="gj-bar">${id}${waitingPill}${toggle}${callPart}</div>` + (call && caption ? `<div class="gj-caption">${CAPTION}</div>` : '');
}
