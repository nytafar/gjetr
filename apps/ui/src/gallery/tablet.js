// Design round 3: larger screens. One screen with a switcher for the concepts. What was decided (#10) is the
// main part: each side panel docks on its own (the pin in its header, or the switch), a docked panel is resized
// by dragging its edge, a call to an agent sits in that agent's pane while a call to the Chief of Staff sits in
// the agents panel where it lives, and settings is two tiers (two panes, or stacked on a phone held upright).
// The device switch shows the same frame on the tablet, a phone held sideways and a phone upright.
// Where things go is not decided here: `src/frame/layout.ts` is the policy every frame shares.
// Nothing is dropped: "Later" keeps the explorations for coming rounds (rails, one tabbed sidebar, split), and the
// options marked "(alt)" are the alternatives not chosen (the call across the screen or in the left dock; settings
// as one column, a narrow column or a sheet), kept to compare against.
// The panels, the native view and settings are the real gallery pages (`?embed=1`) in iframes; the frame
// around them is drawn here. Not built into the app (build.mjs skips it with --app).
import { Circle, Link, List, Maximize, Music, Palette, PanelLeft, PanelRight, PinOff, SlidersHorizontal } from 'lucide';
import { callPlace, dragWidth, frameLayout, maxDockWidth } from '../frame/layout.ts';
import { AGENTS, COS, FOCUSED, SPACES } from './fixture.js';
import { icon as baseIcon } from './icons.js';
import { counts, esc, ringAvatar, topBar } from './lib.js';
import { rail, TERM_LINES } from './terminal.js';

// Icons only this page uses, so the app's bundle does not carry them.
const EXTRA = { circle: Circle, link: Link, list: List, maximize: Maximize, music: Music, palette: Palette, 'panel-left': PanelLeft, 'panel-right': PanelRight, 'pin-off': PinOff, 'sliders-horizontal': SlidersHorizontal };
function icon(name, size = '', cls = '') {
	const node = EXTRA[name];
	if (!node) return baseIcon(name, size, cls);
	const kids = node[2].map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
	return `<svg class="gj-ico${size ? ` gj-ico-${size}` : ''}${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${kids}</svg>`;
}

// ---- State: the query string wins, then the last pick, then the default ---------------------------------
const DEFAULTS = { device: 'tablet', dockWs: '1', dockAg: '1', last: 'workspace', wWs: '320', wAg: '340', center: 'native', call: 'none', settings: 'closed', later: 'none', second: 'agent', ws: '0.5', theme: 'natt', ui: 'open' };
const query = new URLSearchParams(location.search);
const S = {};
for (const [k, v] of Object.entries(DEFAULTS)) S[k] = query.get(k) ?? localStorage.getItem(`gj.tab2.${k}`) ?? v;
const save = () => {
	for (const k of Object.keys(DEFAULTS)) localStorage.setItem(`gj.tab2.${k}`, S[k]);
	localStorage.setItem('gj.theme', S.theme);
};
let open = null; // the panel slid over the middle: 'workspace' | 'agents' | null
let chiefOpen = false; // the Chief of Staff's call is open on its spot in the docked agents panel
let setPage = null; // stacked settings: the section open over the list, or null for the list

// The devices, in dp. The tablet is whatever this window is; the phones are a Galaxy S22+ (384 × 832).
const DEVICES = { tablet: null, 'phone-land': { width: 832, height: 384 }, 'phone-port': { width: 384, height: 832 } };
const prefs = () => ({ dock: { workspace: S.dockWs === '1', agents: S.dockAg === '1' }, width: { workspace: Number(S.wWs), agents: Number(S.wAg) }, last: S.last });

// ---- The concepts ----------------------------------------------------------------------------------------
const CONCEPTS = [
	{ name: 'device', label: 'Device', options: [['tablet', 'Tablet', ''], ['phone-land', 'Phone sideways', 'The same frame at 832 × 384: both panels docked shrink toward 240 dp each, the middle keeps 320.'], ['phone-port', 'Phone upright', 'Under 600 dp nothing docks: both panels slide over, settings is stacked.']] },
	{ name: 'dockWs', label: 'Workspace', when: () => S.later === 'none', options: [['1', 'Docked', 'Stays beside the middle. Drag its edge to resize (snaps at 280, 340, 420); the pin in its header undocks it.'], ['0', 'Overlay', 'Slides over the middle, as on the phone. The pin in its header docks it.']] },
	{ name: 'dockAg', label: 'Agents', when: () => S.later === 'none', options: [['1', 'Docked', 'Stays beside the middle, with the Chief of Staff pinned on top. Drag its edge; the pin undocks it.'], ['0', 'Overlay', 'Slides over the middle from the right, from the pill or the edge.']] },
	{ name: 'center', label: 'Middle', options: [['native', 'Native view', ''], ['terminal', 'Terminal', '']] },
	{
		name: 'call',
		label: 'Call',
		options: [
			['none', 'No call', ''],
			['agent', 'Agent’s line', 'A call to this agent’s own line: the voice strip sits over its bar, in its pane.'],
			['chief', 'Chief of Staff', 'A call to the Chief of Staff sits where it lives: opened, its spot in the agents panel becomes a row of its own with the call; not opened, it is a collapsed row in that spot. With the agents panel not docked the call falls back to the pane.'],
			['full', 'Full width (alt)', 'Not chosen: the strip spans the whole screen above every pane.'],
			['dock', 'Left dock (alt)', 'Not chosen: a call card at the foot of the workspace dock; without the dock it falls back to the pane.'],
		],
	},
	{
		name: 'settings',
		label: 'Settings',
		options: [
			['closed', 'Closed', ''],
			['open', 'Two tiers', 'Sections beside the section from 600 dp up; stacked on a phone held upright (the sections, then one section over them).'],
			['column', 'One column (alt)', 'Not chosen: today, one long column across the screen.'],
			['narrow', 'Narrow column (alt)', 'Not chosen: the same page held to 680 dp in the middle.'],
			['sheet', 'Sheet (alt)', 'Not chosen: two tiers in a sheet over the panes, which stay where they were.'],
		],
	},
	{ name: 'later', label: 'Later', options: [['none', '—', ''], ['rails', 'Rails', 'Exploration, not decided: both panels folded to 72 dp rails.'], ['tabs', 'One sidebar', 'Exploration: one docked sidebar with Workspace and Agents as tabs.'], ['split', 'Split', 'Later, with herdr’s tab model. The Chief of Staff is the first to use it: it stays in one pane, and the agents it is working with open in the other.']] },
	{ name: 'second', label: 'Split', when: () => S.later === 'split', options: [['agent', 'CoS + agents', 'The Chief of Staff on the left; the agents it works with open on the right.'], ['term', 'Native + terminal', 'One agent: its native view on the left, its terminal on the right.']] },
	{ name: 'theme', label: 'Theme', options: [['natt', 'Night', ''], ['dag', 'Day', '']] },
];

// ---- Pieces ------------------------------------------------------------------------------------------------
const frame = (src, cls = '') => `<iframe class="tb-if ${cls}" src="${src}${src.includes('?') ? '&' : '?'}embed=1&theme=${S.theme}"></iframe>`;
const WAITING = counts(AGENTS);
const SECOND = AGENTS.find((a) => a.state === 'blocked') ?? AGENTS[1];
const AGENT_CALL = { state: 'listening', line: FOCUSED.name, time: '0:41', caption: '<b>You</b> og hold tastelinja på én rad', elsewhere: false };
const CHIEF_CALL = { state: 'speaking', line: 'Chief of Staff', time: '3:12', caption: '<b>CoS</b> Sendt. «design round 2» har fått beskjeden og jobber med tastelinja nå.', elsewhere: true };

const term = () => `<div class="tb-term"><pre class="gj-term">${[...TERM_LINES.slice(0, 13), ...TERM_LINES].join('\n')}</pre>${rail({ cols: 11 })}</div>`;
const native = () => `<div class="tb-native">${frame('native.html?rounds=2')}</div>`;

/** One session pane: its bar, and the voice strip over it when the call's place is this pane. */
function pane(agent, view, { voice = null, id = 'a', focused = true } = {}) {
	const body = view === 'terminal' ? term() : native();
	return `<section class="tb-pane" data-pane="${id}"${focused ? ' data-focus' : ''}><div class="tb-bar">${topBar({ agent, lines: 'two', view, voice, waiting: WAITING })}</div>${body}</section>`;
}

/** The Chief of Staff's call on its own row, at the head of the docked agents panel. */
const chiefCallRow = () =>
	`<div class="tb-chiefcall" data-ind="ring">${ringAvatar(COS)}<span class="tb-chiefcall-t"><b>Chief of Staff</b><small><i class="tb-live"></i>Speaking · 3:12</small></span>` +
	`<button aria-label="Mute">${icon('mic', 's')}</button><button aria-label="Hold">${icon('pause', 's')}</button><button class="tb-end" aria-label="Hang up">${icon('phone-off', 's')}</button>` +
	`<p class="tb-chiefcall-c">${CHIEF_CALL.caption}</p></div>`;

const pin = (side, docked) => `<button class="tb-pin" data-pin="${side}" aria-label="${docked ? 'Undock' : 'Dock'} the ${side} panel" title="${docked ? 'Undock' : 'Dock'}">${icon(docked ? 'pin-off' : 'pin', 's')}</button>`;
const handle = (side) => `<div class="tb-handle" data-drag="${side}" aria-label="Resize the ${side} panel"><i></i></div>`;
const PAGE = { workspace: 'workspace.html', agents: 'agents.html' };

function docked(side, width, before = '', after = '') {
	return `<aside class="tb-dock" data-side="${side}" style="width:${width}px">${before}<div class="tb-dock-page">${frame(PAGE[side])}${pin(side, true)}</div>${after}</aside>`;
}
/** Alternative not chosen: the call as a card at the foot of the left dock. */
const callCard = () =>
	`<div class="tb-callcard">${icon('phone', 's')}<span><b>Chief of Staff</b><small>Speaking · 3:12</small></span><button aria-label="Mute">${icon('mic', 's')}</button><button aria-label="Hold">${icon('pause', 's')}</button><button class="tb-end" aria-label="Hang up">${icon('phone-off', 's')}</button></div>`;

// ---- The decided frame ----------------------------------------------------------------------------------------
function decided(L) {
	const call = S.call === 'agent' || S.call === 'chief' ? S.call : null;
	const where = call ? callPlace(L, call) : null;
	// The alternatives not chosen: the strip across the whole screen (drawn in draw()), or a card in the left dock.
	const inLeftDock = S.call === 'dock' && L.workspace.mode === 'docked';
	const voice = call === 'agent' ? AGENT_CALL : where === 'pane' || (S.call === 'dock' && !inLeftDock) ? CHIEF_CALL : null;
	let html = '';
	if (L.workspace.mode === 'docked') html += docked('workspace', L.workspace.width, '', inLeftDock ? callCard() : '') + handle('workspace');
	html += `<div class="tb-mid">${pane(FOCUSED, S.center, { voice })}</div>`;
	if (L.agents.mode === 'docked') html += handle('agents') + docked('agents', L.agents.width);
	chiefOpen = where === 'agents-panel';
	for (const side of ['workspace', 'agents']) {
		if (L[side].mode !== 'overlay') continue;
		html += `<button class="tb-grip" data-side="${side}" data-open="${side}" aria-label="Open the ${side} panel"></button>`;
		if (open === side)
			html += `<div class="tb-scrim" data-close></div><aside class="tb-over" data-side="${side}" style="width:${L[side].width}px"><div class="tb-dock-page">${frame(PAGE[side])}${L.canDock ? pin(side, false) : ''}</div></aside>`;
	}
	return html;
}

// ---- Later: the explorations kept for the next round ------------------------------------------------------
function leftRail() {
	const spaces = SPACES.map((s) => {
		const n = AGENTS.filter((a) => a.space === s.id && (a.state === 'blocked' || a.state === 'done')).length;
		return `<button class="tb-rail-sp" title="${esc(s.id)}" data-open="workspace"><b>${esc(s.id.slice(0, 2))}</b>${n ? `<i>${n}</i>` : ''}</button>`;
	}).join('');
	return `<nav class="tb-rail" data-side="l"><button class="tb-rail-top" data-open="workspace">${icon('panel-left', 's')}</button>${spaces}<span class="tb-grow"></span><button class="tb-rail-btn">${icon('plus', 's')}</button><button class="tb-rail-btn">${icon('bell', 's')}</button><button class="tb-rail-btn" data-settings-open>${icon('settings', 's')}</button></nav>`;
}
function rightRail() {
	const order = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 };
	const list = [...AGENTS].sort((a, b) => order[a.state] - order[b.state] || a.min - b.min).slice(0, 9);
	return `<nav class="tb-rail" data-side="r" data-ind="ring"><button class="tb-rail-top" data-open="agents">${icon('panel-right', 's')}</button><button class="tb-rail-ag" data-open="agents">${ringAvatar(COS)}</button><span class="tb-rail-sep"></span>${list.map((a) => `<button class="tb-rail-ag" data-open="agents" title="${esc(a.name)}">${ringAvatar(a)}</button>`).join('')}</nav>`;
}
function later() {
	const voice = S.call === 'agent' ? AGENT_CALL : S.call === 'chief' ? CHIEF_CALL : null;
	const over = open ? `<div class="tb-scrim" data-close></div><aside class="tb-over" data-side="${open}" data-by-rail style="width:360px"><div class="tb-dock-page">${frame(PAGE[open])}</div></aside>` : '';
	if (S.later === 'rails') return leftRail() + `<div class="tb-mid">${pane(FOCUSED, S.center, { voice })}</div>` + rightRail() + over;
	if (S.later === 'tabs') {
		const tab = localStorage.getItem('gj.tab2.sidetab') ?? 'workspace';
		return `<aside class="tb-dock" data-side="workspace" style="width:${S.wWs}px"><div class="tb-tabs" role="tablist"><button data-sidetab="workspace" aria-selected="${tab === 'workspace'}">Workspace</button><button data-sidetab="agents" aria-selected="${tab === 'agents'}">Agents <span class="tb-tabs-n">${WAITING}</span></button></div><div class="tb-dock-page">${frame(PAGE[tab])}</div></aside>${handle('workspace')}<div class="tb-mid">${pane(FOCUSED, S.center, { voice })}</div>`;
	}
	// The Chief of Staff in the left pane; the agent it works with (or a second agent) opens in the right.
	const left = S.second === 'term' ? pane(FOCUSED, 'native', { voice }) : pane(COS, 'native', { voice: S.call === 'chief' ? { ...CHIEF_CALL, elsewhere: false } : voice });
	const right = S.second === 'term' ? pane(FOCUSED, 'terminal', { id: 'b', focused: false }) : pane(FOCUSED, S.center, { id: 'b', focused: false });
	return `<aside class="tb-dock" data-side="workspace" style="width:${S.wWs}px"><div class="tb-dock-page">${frame(PAGE.workspace)}</div></aside>${handle('workspace')}<div class="tb-mid tb-split" style="--ws:${S.ws}">${left}<div class="tb-handle" data-drag="split"><i></i></div>${right}</div>`;
}

// ---- Settings: two tiers ------------------------------------------------------------------------------------------
const SECTION_ICON = { Appearance: 'palette', 'Agent rows': 'list', Views: 'message-square-text', Terminal: 'square-terminal', Notifications: 'bell', Connection: 'link', Voice: 'phone', 'Hold music': 'music' };

function settings(L) {
	if (S.settings === 'closed') return '';
	const back = `<header class="tb-set-head"><button class="gj-iconbtn" data-settings-back aria-label="Back">${icon('arrow-left')}</button><h1>Settings</h1></header>`;
	// Alternatives not chosen: one column (today), the column held narrow, and two tiers in a sheet.
	if (S.settings === 'column' || S.settings === 'narrow') return `<div class="tb-set" data-kind="${S.settings}">${back}<div class="tb-set-col">${frame('settings.html', 'tb-set-if')}</div></div>`;
	if (S.settings === 'sheet') return `<div class="tb-scrim" data-settings-back></div><div class="tb-set" data-kind="two-pane" data-sheet>${back}<div class="tb-set2"><nav class="tb-set-nav" id="setnav"></nav><div class="tb-set-detail">${frame('settings.html', 'tb-set-if')}</div></div></div>`;
	const stacked = L.settings === 'stacked';
	const view = stacked && setPage !== null ? 'detail' : 'list';
	const title = stacked && setPage !== null ? '<span id="settitle">Settings</span>' : 'Settings';
	return `<div class="tb-set" data-kind="${L.settings}" data-view="${view}"><header class="tb-set-head"><button class="gj-iconbtn" data-settings-back aria-label="Back">${icon('arrow-left')}</button><h1>${title}</h1></header><div class="tb-set2"><nav class="tb-set-nav" id="setnav"></nav><div class="tb-set-detail">${frame('settings.html', 'tb-set-if')}</div></div></div>`;
}

/**
 * Two tiers on the real settings page: its sections (a heading, its card, its foot note, up to the next
 * heading) are listed, and one is shown at a time. The page redraws itself when a setting changes, so the
 * sections are found again after every redraw.
 */
function wireSettings(L) {
	const ifr = document.querySelector('.tb-set-if');
	const nav = document.getElementById('setnav');
	if (!ifr) return;
	ifr.addEventListener('load', () => {
		const doc = ifr.contentDocument;
		const st = doc.createElement('style');
		st.textContent = '.gj-set > .gj-set-head { display: none !important; } .gj-set { padding-top: 8px; }';
		doc.head.append(st);
		if (!nav) return; // one column: the page as it is
		const sections = () => {
			const body = doc.querySelector('.gj-set-body') ?? doc.querySelector('.gj-set');
			const out = [];
			for (const el of body ? [...body.children] : []) {
				if (el.matches('h2')) out.push({ title: el.textContent.trim(), els: [el] });
				else if (out.length) out.at(-1).els.push(el);
			}
			return out;
		};
		const name = (t) => t.charAt(0) + t.slice(1).toLowerCase();
		let current = L.settings === 'stacked' ? (setPage ?? 0) : Math.max(0, Number(localStorage.getItem('gj.tab2.settab') ?? 0));
		const apply = () => {
			const list = sections();
			if (current >= list.length) current = 0;
			list.forEach((g, j) => g.els.forEach((el) => (el.style.display = current === j ? '' : 'none')));
			// In the stacked list the section's own heading is the bar's title, so it goes.
			if (L.settings === 'stacked' && list[current]) list[current].els[0].style.display = 'none';
			nav.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-current', String(L.settings === 'two-pane' && current === j)));
			const t = document.getElementById('settitle');
			if (t && list[current]) t.textContent = name(list[current].title);
		};
		const summary = (g) => [...(g.els[1]?.querySelectorAll('.gj-set-name') ?? [])].slice(0, 3).map((x) => x.textContent.trim()).filter(Boolean).join(', ');
		nav.innerHTML = sections()
			.map((g) => `<button>${icon(SECTION_ICON[name(g.title)] ?? 'circle', 's')}<span><b>${esc(name(g.title))}</b><small>${esc(summary(g))}</small></span>${icon('chevron-right', 'xs')}</button>`)
			.join('');
		nav.querySelectorAll('button').forEach((b, i) =>
			b.addEventListener('click', () => {
				current = i;
				localStorage.setItem('gj.tab2.settab', String(i));
				if (L.settings === 'stacked') {
					setPage = i;
					app.querySelector('.tb-set').dataset.view = 'detail';
					const h = app.querySelector('.tb-set-head h1');
					h.innerHTML = '<span id="settitle"></span>';
				}
				apply();
				doc.scrollingElement.scrollTop = 0;
			}),
		);
		apply();
		new MutationObserver(apply).observe(doc.body, { childList: true, subtree: true });
	});
}

// ---- The switcher ------------------------------------------------------------------------------------------
function switcher(L) {
	const rows = CONCEPTS.filter((c) => !c.when || c.when())
		.map((c) => {
			const cur = c.options.find(([v]) => v === S[c.name]) ?? c.options[0];
			return `<div class="tb-sw-row"><span class="tb-sw-l">${c.label}</span><div class="tb-sw-seg">${c.options.map(([v, l]) => `<button data-set="${c.name}" data-v="${v}" aria-pressed="${S[c.name] === v}">${l}</button>`).join('')}</div>${cur[2] ? `<p class="tb-sw-d">${cur[2]}</p>` : ''}</div>`;
		})
		.join('');
	const place = (p) => (p.mode === 'docked' ? `docked ${p.width}` : `overlay${p.why === 'off' ? '' : ` (${p.why})`}`);
	const out = L ? `<p class="tb-sw-d tb-sw-w">Screen ${L.middle + (L.workspace.mode === 'docked' ? L.workspace.width : 0) + (L.agents.mode === 'docked' ? L.agents.width : 0)} dp wide · workspace ${place(L.workspace)} · agents ${place(L.agents)} · middle ${L.middle} · settings ${L.settings}. From <code>frameLayout()</code>.</p>` : '';
	return `<div class="tb-sw" data-ui="${S.ui}"><button class="tb-sw-fab" data-ui-toggle aria-label="Concepts">${icon(S.ui === 'open' ? 'x' : 'sliders-horizontal', 's')}</button><div class="tb-sw-card"><header><b>Larger screens · round 3</b><span>a mock-up · #10</span><button data-fs>${icon('maximize', 'xs')} Full screen</button></header>${rows}${out}</div></div>`;
}

// ---- Draw and wire -------------------------------------------------------------------------------------------
const app = document.getElementById('stage');
let screen = { width: innerWidth, height: innerHeight, scale: 1 };
let layout = null;

function measure() {
	const d = DEVICES[S.device];
	if (!d) return { width: innerWidth, height: innerHeight, scale: 1 };
	const scale = Math.min(1, (innerWidth - 16) / d.width, (innerHeight - 16) / d.height);
	return { ...d, scale };
}

function draw() {
	document.documentElement.dataset.theme = S.theme;
	chiefOpen = false;
	screen = measure();
	layout = S.later === 'none' ? frameLayout(screen, prefs()) : null;
	const L = layout ?? frameLayout(screen, prefs());
	if (L.settings === 'two-pane') setPage = null;
	app.className = 'tb-stage';
	app.dataset.device = S.device;
	const style = `width:${screen.width}px;height:${screen.height}px;transform:scale(${screen.scale})`;
	// Alternative not chosen: the call's strip across the whole screen, above every pane.
	const strip = S.call === 'full' ? `<div class="tb-strip">${topBar({ agent: FOCUSED, lines: 'two', view: 'native', voice: CHIEF_CALL, waiting: '' }).replace(/<div class="gj-bar">[\s\S]*$/, '')}</div>` : '';
	app.innerHTML = `<div class="tb" data-later="${S.later}" style="${style}">${strip}<div class="tb-body">${layout ? decided(layout) : later()}</div>${settings(L)}</div>${switcher(layout)}`;
	wireSettings(L);
	save();
}
const redrawSwitcher = () => {
	const sw = app.querySelector('.tb-sw');
	if (sw) sw.outerHTML = switcher(layout);
};

app.addEventListener('click', (e) => {
	const t = e.target.closest('[data-set], [data-open], [data-close], [data-pin], [data-ui-toggle], [data-fs], [data-settings-back], [data-settings-open], [data-sidetab], .gj-waiting, [data-toggle-view], .gj-iconbtn');
	if (!t) return;
	if (t.dataset.set) {
		S[t.dataset.set] = t.dataset.v;
		open = null;
		setPage = null;
		draw();
	} else if (t.dataset.open) {
		open = open === t.dataset.open ? null : t.dataset.open;
		draw();
	} else if (t.dataset.close !== undefined) {
		open = null;
		draw();
	} else if (t.dataset.pin) {
		const key = t.dataset.pin === 'workspace' ? 'dockWs' : 'dockAg';
		S[key] = S[key] === '1' ? '0' : '1';
		if (S[key] === '1') S.last = t.dataset.pin; // the panel docked last wins when there is room for one

		open = null;
		draw();
	} else if (t.dataset.uiToggle !== undefined) {
		S.ui = S.ui === 'open' ? 'closed' : 'open';
		save();
		redrawSwitcher();
	} else if (t.dataset.fs !== undefined) {
		document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
	} else if (t.dataset.settingsBack !== undefined) {
		if (setPage !== null) setPage = null;
		else S.settings = 'closed';
		draw();
	} else if (t.dataset.settingsOpen !== undefined) {
		S.settings = 'open';
		draw();
	} else if (t.dataset.sidetab) {
		localStorage.setItem('gj.tab2.sidetab', t.dataset.sidetab);
		draw();
	} else if (t.matches('.gj-waiting')) {
		if (layout && layout.agents.mode === 'overlay') open = 'agents';
		draw();
	} else if (t.dataset.toggleView !== undefined) {
		if (t.closest('[data-pane]')?.dataset.pane === 'a') S.center = S.center === 'native' ? 'terminal' : 'native';
		draw();
	}
});

// The Chief of Staff's spot in the agents page: collapsed (the page's own pinned row) when not opened; opened,
// the spot becomes a row of its own carrying the call.
app.addEventListener(
	'load',
	(e) => {
		const f = e.target;
		if (!(f instanceof HTMLIFrameElement) || !f.src.includes('agents.html') || !chiefOpen || !f.closest('.tb-dock')) return;
		const doc = f.contentDocument;
		const spot = doc.querySelector('.gj-cos');
		if (!spot) return;
		const link = doc.createElement('link');
		link.rel = 'stylesheet';
		link.href = 'tablet.css';
		doc.head.append(link);
		spot.outerHTML = chiefCallRow();
	},
	true,
);

// The workspace panel's own Settings button is inside its page: listen for it there.
app.addEventListener(
	'load',
	(e) => {
		const f = e.target;
		if (!(f instanceof HTMLIFrameElement) || !f.src.includes('workspace.html')) return;
		f.contentDocument.addEventListener('click', (ev) => {
			const b = ev.target.closest('[aria-label="Settings"], [data-go="settings"], a[href*="settings"]');
			if (!b) return;
			ev.preventDefault();
			S.settings = 'open';
			open = null;
			draw();
		});
	},
	true,
);

// Resizing: a handle drags its panel's width through the shared policy (snaps, limits, room for the middle).
app.addEventListener('pointerdown', (e) => {
	const h = e.target.closest('[data-drag]');
	if (!h) return;
	const side = h.dataset.drag;
	const tb = app.querySelector('.tb');
	const rect = tb.getBoundingClientRect();
	h.setPointerCapture(e.pointerId);
	tb.dataset.dragging = side;
	const badge = document.createElement('div');
	badge.className = 'tb-badge';
	tb.append(badge);
	const dock = side === 'split' ? null : tb.querySelector(`.tb-dock[data-side="${side}"]`);
	const mid = tb.querySelector('.tb-split');
	const move = (ev) => {
		const x = (ev.clientX - rect.left) / screen.scale;
		if (side === 'split') {
			const r = mid.getBoundingClientRect();
			let f = Math.min(0.75, Math.max(0.25, (ev.clientX - r.left) / r.width));
			if (Math.abs(f - 0.5) < 0.03) f = 0.5;
			S.ws = f.toFixed(3);
			mid.style.setProperty('--ws', S.ws);
			badge.textContent = `${Math.round(f * 100)} / ${Math.round((1 - f) * 100)}`;
		} else {
			const raw = side === 'workspace' ? x : screen.width - x;
			let { width, snapped } = dragWidth(raw);
			const max = layout ? maxDockWidth(screen, layout, side) : 480;
			if (width > max) [width, snapped] = [max, false];
			S[side === 'workspace' ? 'wWs' : 'wAg'] = String(width);
			dock.style.width = `${width}px`;
			badge.textContent = `${width} dp${snapped ? ' · snapped' : ''}${width === max && layout ? ' · the middle keeps 320' : ''}`;
		}
		badge.style.left = `${x}px`;
	};
	const up = () => {
		h.removeEventListener('pointermove', move);
		delete tb.dataset.dragging;
		badge.remove();
		save();
		draw();
	};
	h.addEventListener('pointermove', move);
	h.addEventListener('pointerup', up, { once: true });
	h.addEventListener('pointercancel', up, { once: true });
});

addEventListener('resize', () => {
	if (!DEVICES[S.device]) draw();
});
draw();
document.documentElement.dataset.ready = '1';
