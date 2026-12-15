// Design round 3: the tablet. One screen, the whole viewport, with a switcher for the concepts: how the two
// panels dock (overlay as on the phone, docked, collapsed to rails, one tabbed sidebar, two sessions side by
// side), how a docked panel is resized, where the call sits, and settings in one column or two tiers.
// The panels, the native view and settings are the real gallery pages (`?embed=1`) in iframes; the frame
// around them, the rails and the switcher are drawn here. Not built into the app (build.mjs skips it with --app).
import { AGENTS, COS, FOCUSED, SPACES } from './fixture.js';
import { Circle, Link, List, Maximize, Music, Palette, PanelLeft, PanelRight, SlidersHorizontal } from 'lucide';
import { icon as baseIcon } from './icons.js';
import { counts, esc, ringAvatar, topBar } from './lib.js';
import { rail, TERM_LINES } from './terminal.js';

// Icons only this page uses, so the app's bundle does not carry them.
const EXTRA = { circle: Circle, link: Link, list: List, maximize: Maximize, music: Music, palette: Palette, 'panel-left': PanelLeft, 'panel-right': PanelRight, 'sliders-horizontal': SlidersHorizontal };
function icon(name, size = '', cls = '') {
	const node = EXTRA[name];
	if (!node) return baseIcon(name, size, cls);
	const kids = node[2].map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
	return `<svg class="gj-ico${size ? ` gj-ico-${size}` : ''}${cls ? ` ${cls}` : ''}" viewBox="0 0 24 24" aria-hidden="true">${kids}</svg>`;
}

// ---- State: the query string wins, then the last pick, then the default ---------------------------------
const DEFAULTS = { layout: 'dock-lr', center: 'native', second: 'agent', call: 'off', settings: 'closed', theme: 'natt', wl: '320', wr: '340', ws: '0.5', ui: 'open' };
const query = new URLSearchParams(location.search);
const S = {};
for (const [k, v] of Object.entries(DEFAULTS)) S[k] = query.get(k) ?? localStorage.getItem(`gj.tab.${k}`) ?? v;
const save = () => {
	for (const k of Object.keys(DEFAULTS)) localStorage.setItem(`gj.tab.${k}`, S[k]);
	localStorage.setItem('gj.theme', S.theme);
};
let open = null; // the panel slid over the middle: 'ws' | 'ag' | null

// ---- The concepts, with what each one means --------------------------------------------------------------
const CONCEPTS = [
	{
		name: 'layout',
		label: 'Panels',
		options: [
			['overlay', 'Overlay', 'Today, stretched: both panels slide over the middle. Edge grips stand in for the swipe from the middle.'],
			['dock-l', 'Dock left', 'Workspace stays open on the left; agents slide over from the right when the pill is tapped.'],
			['dock-lr', 'Dock both', 'Three panes: workspace, the session, agents. Drag either edge; drag a panel thin and it folds to a rail.'],
			['rail', 'Rails', 'Both panels folded to 72 dp rails: spaces on the left, agents by need on the right. Tap a rail to slide its panel over; drag its edge to dock it.'],
			['tabs', 'One sidebar', 'One docked sidebar with Workspace and Agents as tabs. The middle keeps most of the width.'],
			['split', 'Split', 'Two sessions side by side under the workspace dock, each with its own bar. Drag the divider; the focused pane has the accent edge.'],
		],
	},
	{ name: 'center', label: 'Middle', options: [['native', 'Native view', 'The plugin’s native view, centred to a reading width.'], ['terminal', 'Terminal', 'The terminal fills the pane; the key rail runs its full width.']] },
	{ name: 'second', label: 'Split right', when: () => S.layout === 'split', options: [['agent', 'Another agent', 'The right pane is a second agent, here the one waiting for a permission.'], ['term', 'Same agent', 'The right pane is the left agent’s terminal: read the native view, type in the terminal.']] },
	{
		name: 'call',
		label: 'Call',
		options: [
			['off', 'No call', ''],
			['pane', 'In the pane', 'The voice strip sits over the session’s bar, as on the phone.'],
			['full', 'Full width', 'The strip spans the whole screen above every pane, so it stays put when panes change.'],
			['dock', 'In the dock', 'A call card at the foot of the left dock or rail; the session’s bar stays one line.'],
		],
	},
	{
		name: 'settings',
		label: 'Settings',
		options: [
			['closed', 'Closed', ''],
			['column', 'One column', 'Today: one long column across the whole screen.'],
			['narrow', 'Narrow column', 'The same page held to 680 dp in the middle; the least work.'],
			['two', 'Two tiers', 'Sections on the left, the section on the right, full screen.'],
			['sheet', 'Sheet', 'Two tiers in a sheet over the panes, which stay where they were.'],
		],
	},
	{ name: 'theme', label: 'Theme', options: [['natt', 'Night', ''], ['dag', 'Day', '']] },
];

// ---- Pieces ------------------------------------------------------------------------------------------------
const theme = () => `theme=${S.theme}`;
const frame = (src, cls = '') => `<iframe class="tb-if ${cls}" src="${src}${src.includes('?') ? '&' : '?'}embed=1&${theme()}" loading="eager"></iframe>`;
const WAITING = counts(AGENTS);
const SECOND = AGENTS.find((a) => a.state === 'blocked') ?? AGENTS[1];
const VOICE = { state: 'speaking', line: 'Chief of Staff', time: '3:12', caption: '<b>CoS</b> Sendt. «design round 2» har fått beskjeden og jobber med tastelinja nå.', elsewhere: true };

const term = () => `<div class="tb-term"><pre class="gj-term">${[...TERM_LINES.slice(0, 13), ...TERM_LINES].join('\n')}</pre>${rail({ cols: 11 })}</div>`;
const native = () => `<div class="tb-native">${frame('native.html?rounds=2')}</div>`;

/** One session pane: its bar (and the voice strip when the call sits in the pane) over its content. */
function pane(agent, view, { focused = false, id = '' } = {}) {
	const voice = S.call === 'pane' && focused ? VOICE : null;
	const body = view === 'terminal' ? term() : native();
	return `<section class="tb-pane" data-pane="${id}"${focused ? ' data-focus' : ''}><div class="tb-bar">${topBar({ agent, lines: 'two', view, voice, waiting: WAITING })}</div>${body}</section>`;
}

function middle() {
	if (S.layout !== 'split') return `<div class="tb-mid">${pane(FOCUSED, S.center, { focused: true, id: 'a' })}</div>`;
	const right = S.second === 'term' ? pane(FOCUSED, 'terminal', { id: 'b' }) : pane(SECOND, 'terminal', { id: 'b' });
	return `<div class="tb-mid tb-split" style="--ws:${S.ws}">${pane(FOCUSED, S.second === 'term' ? 'native' : S.center, { focused: true, id: 'a' })}<div class="tb-handle" data-drag="ws" aria-label="Resize the two panes"><i></i></div>${right}</div>`;
}

// The left rail: machines' spaces as letters, the foot as in the workspace panel.
function leftRail() {
	const spaces = SPACES.map((s) => {
		const n = AGENTS.filter((a) => a.space === s.id && (a.state === 'blocked' || a.state === 'done')).length;
		return `<button class="tb-rail-sp" title="${esc(s.id)}" data-open="ws"><b>${esc(s.id.slice(0, 2))}</b>${n ? `<i>${n}</i>` : ''}</button>`;
	}).join('');
	const call = S.call === 'dock' ? `<button class="tb-rail-call" aria-label="On a call with the Chief of Staff">${icon('phone', 's')}<span>3:12</span></button>` : '';
	return `<nav class="tb-rail" data-side="l"><button class="tb-rail-top" data-open="ws" aria-label="Open the workspace">${icon('panel-left', 's')}</button>${spaces}<span class="tb-grow"></span>${call}<button class="tb-rail-btn">${icon('plus', 's')}</button><button class="tb-rail-btn">${icon('bell', 's')}</button><button class="tb-rail-btn">${icon('settings', 's')}</button></nav>`;
}

// The right rail: the Chief of Staff, then agents by what needs you.
function rightRail() {
	const order = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 };
	const list = [...AGENTS].sort((a, b) => order[a.state] - order[b.state] || a.min - b.min).slice(0, 9);
	return `<nav class="tb-rail" data-side="r" data-ind="ring"><button class="tb-rail-top" data-open="ag" aria-label="Open the agents">${icon('panel-right', 's')}</button><button class="tb-rail-ag" data-open="ag" title="Chief of Staff">${ringAvatar(COS)}</button><span class="tb-rail-sep"></span>${list.map((a) => `<button class="tb-rail-ag" data-open="ag" title="${esc(a.name)}">${ringAvatar(a)}</button>`).join('')}</nav>`;
}

const dock = (side, inner) => `<aside class="tb-dock" data-side="${side}">${inner}</aside>`;
const handle = (key) => `<div class="tb-handle" data-drag="${key}" aria-label="Resize"><i></i></div>`;
const callCard = () => (S.call === 'dock' ? `<div class="tb-callcard">${icon('phone', 's')}<span><b>Chief of Staff</b><small>Speaking · 3:12</small></span><button aria-label="Mute">${icon('mic', 's')}</button><button aria-label="Hold">${icon('pause', 's')}</button><button class="tb-end" aria-label="Hang up">${icon('phone-off', 's')}</button></div>` : '');

function leftDock() {
	if (Number(S.wl) <= 72) return leftRail();
	return dock('l', `${frame('workspace.html')}${callCard()}`) + handle('wl');
}
function rightDock() {
	if (Number(S.wr) <= 72) return rightRail();
	return handle('wr') + dock('r', frame('agents.html'));
}
function tabsDock() {
	const tab = localStorage.getItem('gj.tab.sidetab') ?? 'ws';
	return dock('l', `<div class="tb-tabs" role="tablist"><button data-sidetab="ws" aria-selected="${tab === 'ws'}">Workspace</button><button data-sidetab="ag" aria-selected="${tab === 'ag'}">Agents <span class="tb-tabs-n">${WAITING}</span></button></div>${frame(tab === 'ws' ? 'workspace.html' : 'agents.html')}${callCard()}`) + handle('wl');
}

function overlays() {
	const can = { overlay: ['ws', 'ag'], 'dock-l': ['ag'], 'dock-lr': [], rail: ['ws', 'ag'], tabs: [], split: ['ag'] }[S.layout];
	let html = '';
	if (can.includes('ws')) html += `<button class="tb-grip" data-side="l" data-open="ws" aria-label="Open the workspace"></button>`;
	if (can.includes('ag')) html += `<button class="tb-grip" data-side="r" data-open="ag" aria-label="Open the agents"></button>`;
	if (open && can.includes(open)) {
		html += `<div class="tb-scrim" data-close></div><aside class="tb-over" data-side="${open === 'ws' ? 'l' : 'r'}"${S.layout === 'rail' ? ' data-by-rail' : ''}>${frame(open === 'ws' ? 'workspace.html' : 'agents.html')}</aside>`;
	}
	return html;
}

function body() {
	switch (S.layout) {
		case 'overlay':
			return middle();
		case 'dock-l':
		case 'split':
			return leftDock() + middle();
		case 'dock-lr':
			return leftDock() + middle() + rightDock();
		case 'rail':
			return leftRail() + middle() + rightRail();
		case 'tabs':
			return tabsDock() + middle();
	}
	return middle();
}

// ---- Settings ------------------------------------------------------------------------------------------------
const SECTION_ICON = { Appearance: 'palette', 'Agent rows': 'list', Views: 'message-square-text', 'Native view': 'message-square-text', Terminal: 'square-terminal', Notifications: 'bell', Connection: 'link', Voice: 'phone', 'Hold music': 'music' };

function settings() {
	if (S.settings === 'closed') return '';
	const head = `<header class="tb-set-head"><button class="gj-iconbtn" data-settings-close aria-label="Back">${icon('arrow-left')}</button><h1>Settings</h1></header>`;
	if (S.settings === 'column' || S.settings === 'narrow')
		return `<div class="tb-set" data-kind="${S.settings}">${head}<div class="tb-set-col">${frame('settings.html', 'tb-set-if')}</div></div>`;
	const twoTier = `<div class="tb-set2"><nav class="tb-set-nav" id="setnav"><p class="tb-set-wait">Reading the sections…</p></nav><div class="tb-set-detail">${frame('settings.html', 'tb-set-if tb-set-detail-if')}</div></div>`;
	if (S.settings === 'two') return `<div class="tb-set" data-kind="two">${head}${twoTier}</div>`;
	return `<div class="tb-scrim" data-settings-close></div><div class="tb-set" data-kind="sheet">${head}${twoTier}</div>`;
}

/** Every settings frame: the frame draws its own back arrow and title, so the page's header goes. */
function wireSettings() {
	for (const ifr of document.querySelectorAll('.tb-set-if')) {
		ifr.addEventListener('load', () => {
			const st = ifr.contentDocument.createElement('style');
			st.textContent = '.gj-set > .gj-set-head { display: none !important; } .gj-set { padding-top: 8px; }';
			ifr.contentDocument.head.append(st);
		});
	}
	wireTwoTier();
}

/**
 * Two tiers: read the sections from the real settings page, list them, show one at a time in the detail. A
 * section is its heading, its card and its foot note, up to the next heading. The page redraws itself when a
 * setting changes, so the groups are read again after every redraw.
 */
function wireTwoTier() {
	const ifr = document.querySelector('.tb-set-detail-if');
	const nav = document.getElementById('setnav');
	if (!ifr || !nav) return;
	ifr.addEventListener('load', () => {
		const doc = ifr.contentDocument;
		if (new URLSearchParams(ifr.contentWindow.location.search).get('page')) return; // a second-tier page from a link: shown whole
		const groupsOf = () => {
			const body = doc.querySelector('.gj-set-body') ?? doc.querySelector('.gj-set');
			const groups = [];
			for (const el of body ? [...body.children] : []) {
				if (el.matches('h2')) groups.push({ title: el.textContent.trim(), els: [el] });
				else if (groups.length) groups.at(-1).els.push(el);
			}
			return groups;
		};
		let current = Math.max(0, Number(localStorage.getItem('gj.tab.settab') ?? 0));
		const apply = () => {
			const groups = groupsOf();
			if (current >= groups.length) current = 0;
			groups.forEach((g, j) => g.els.forEach((el) => (el.style.display = current === j ? '' : 'none')));
			nav.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-current', String(current === j)));
			return groups;
		};
		const summary = (g) =>
			[...(g.els[1]?.querySelectorAll('.gj-set-name') ?? [])]
				.slice(0, 3)
				.map((x) => x.textContent.trim())
				.filter(Boolean)
				.join(', ');
		const groups = groupsOf();
		nav.innerHTML = groups
			.map((g) => {
				const name = g.title.charAt(0) + g.title.slice(1).toLowerCase();
				return `<button>${icon(SECTION_ICON[name] ?? 'circle', 's')}<span><b>${esc(name)}</b><small>${esc(summary(g))}</small></span>${icon('chevron-right', 'xs')}</button>`;
			})
			.join('');
		nav.querySelectorAll('button').forEach((b, i) =>
			b.addEventListener('click', () => {
				current = i;
				localStorage.setItem('gj.tab.settab', String(i));
				apply();
				doc.scrollingElement.scrollTop = 0;
			}),
		);
		apply();
		const root = doc.querySelector('.gj-set')?.parentElement ?? doc.body;
		new MutationObserver(() => apply()).observe(root, { childList: true, subtree: true });
	});
}

// ---- The switcher ------------------------------------------------------------------------------------------
function switcher() {
	const rows = CONCEPTS.filter((c) => !c.when || c.when())
		.map((c) => {
			const cur = c.options.find(([v]) => v === S[c.name]) ?? c.options[0];
			return `<div class="tb-sw-row"><span class="tb-sw-l">${c.label}</span><div class="tb-sw-seg">${c.options.map(([v, l]) => `<button data-set="${c.name}" data-v="${v}" aria-pressed="${S[c.name] === v}">${l}</button>`).join('')}</div>${cur[2] ? `<p class="tb-sw-d">${cur[2]}</p>` : ''}</div>`;
		})
		.join('');
	const widths = `<p class="tb-sw-d tb-sw-w">Left ${S.wl <= 72 ? 'rail' : `${S.wl} dp`} · right ${S.wr <= 72 ? 'rail' : `${S.wr} dp`} · screen ${innerWidth}×${innerHeight} dp. Snap points 72 (rail), 280, 340, 420. Double-tap a handle to fold or unfold.</p>`;
	return `<div class="tb-sw" data-ui="${S.ui}"><button class="tb-sw-fab" data-ui-toggle aria-label="Concepts">${icon(S.ui === 'open' ? 'x' : 'sliders-horizontal', 's')}</button><div class="tb-sw-card"><header><b>Tablet · design round 3</b><span>not built, a mock-up</span><button data-fs>${icon('maximize', 'xs')} Full screen</button></header>${rows}${widths}</div></div>`;
}

// ---- Draw and wire -------------------------------------------------------------------------------------------
const app = document.getElementById('stage');
function draw() {
	document.documentElement.dataset.theme = S.theme;
	app.className = 'tb';
	app.dataset.layout = S.layout;
	app.dataset.call = S.call;
	app.style.setProperty('--wl', `${S.wl}px`);
	app.style.setProperty('--wr', `${S.wr}px`);
	const strip = S.call === 'full' ? `<div class="tb-strip">${topBar({ agent: FOCUSED, lines: 'two', view: 'native', voice: VOICE, waiting: '' }).replace(/<div class="gj-bar">[\s\S]*$/, '')}</div>` : '';
	app.innerHTML = `${strip}<div class="tb-body">${body()}${overlays()}</div>${settings()}${switcher()}`;
	wireSettings();
	// The tabbed sidebar names its panel in the tab, so the panel's own heading goes.
	if (S.layout === 'tabs') {
		const f = app.querySelector('.tb-dock .tb-if');
		f?.addEventListener('load', () => {
			const st = f.contentDocument.createElement('style');
			st.textContent = '.gj-panel-head:has(> .gj-panel-title:only-child) { display: none !important; } .gj-panel-head .gj-panel-title { display: none !important; }';
			f.contentDocument.head.append(st);
		});
	}
	save();
}
const redrawSwitcher = () => {
	const sw = app.querySelector('.tb-sw');
	if (sw) sw.outerHTML = switcher();
};

app.addEventListener('click', (e) => {
	const t = e.target.closest('[data-set], [data-open], [data-close], [data-ui-toggle], [data-fs], [data-settings-close], [data-sidetab], .gj-waiting, .tb-rail-btn, [data-toggle-view]');
	if (!t) return;
	if (t.dataset.set) {
		S[t.dataset.set] = t.dataset.v;
		if (t.dataset.set === 'layout') {
			open = null;
			// Folded panels come back at their last width when a layout docks them.
			if (S.layout === 'dock-lr' || S.layout === 'dock-l' || S.layout === 'tabs' || S.layout === 'split') {
				if (Number(S.wl) <= 72) S.wl = localStorage.getItem('gj.tab.wl.last') ?? '320';
				if (Number(S.wr) <= 72) S.wr = localStorage.getItem('gj.tab.wr.last') ?? '340';
			}
		}
		draw();
	} else if (t.dataset.open) {
		open = open === t.dataset.open ? null : t.dataset.open;
		draw();
	} else if (t.dataset.close !== undefined) {
		open = null;
		draw();
	} else if (t.dataset.uiToggle !== undefined) {
		S.ui = S.ui === 'open' ? 'closed' : 'open';
		save();
		redrawSwitcher();
	} else if (t.dataset.fs !== undefined) {
		document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
	} else if (t.dataset.settingsClose !== undefined) {
		S.settings = 'closed';
		draw();
	} else if (t.dataset.sidetab) {
		localStorage.setItem('gj.tab.sidetab', t.dataset.sidetab);
		draw();
	} else if (t.matches('.gj-waiting')) {
		if (S.layout === 'tabs') localStorage.setItem('gj.tab.sidetab', 'ag');
		else if (!(S.layout === 'dock-lr' && Number(S.wr) > 72)) open = 'ag';
		draw();
	} else if (t.matches('.tb-rail-btn') && t.innerHTML.includes('settings')) {
		S.settings = 'two';
		draw();
	} else if (t.dataset.toggleView !== undefined) {
		const p = t.closest('[data-pane]')?.dataset.pane;
		if (p === 'a' && !(S.layout === 'split' && S.second === 'term')) S.center = S.center === 'native' ? 'terminal' : 'native';
		draw();
	}
});

// Resizing: a handle drags its panel's width (or the split's share). Snap near the points; thin enough folds to a rail.
const SNAP = [280, 340, 420];
let last = { key: '', at: 0 };
app.addEventListener('pointerdown', (e) => {
	const h = e.target.closest('[data-drag]');
	if (!h) return;
	const key = h.dataset.drag;
	// Double-tap: fold to the rail, or back to the last width.
	if (last.key === key && e.timeStamp - last.at < 320 && key !== 'ws') {
		const cur = Number(S[key]);
		if (cur > 72) localStorage.setItem(`gj.tab.${key}.last`, String(cur));
		S[key] = cur > 72 ? '72' : (localStorage.getItem(`gj.tab.${key}.last`) ?? '320');
		last = { key: '', at: 0 };
		draw();
		return;
	}
	last = { key, at: e.timeStamp };
	h.setPointerCapture(e.pointerId);
	app.dataset.dragging = key;
	const badge = document.createElement('div');
	badge.className = 'tb-badge';
	app.append(badge);
	const mid = app.querySelector('.tb-split');
	const move = (ev) => {
		let label;
		if (key === 'ws') {
			const r = mid.getBoundingClientRect();
			let f = Math.min(0.75, Math.max(0.25, (ev.clientX - r.left) / r.width));
			if (Math.abs(f - 0.5) < 0.03) f = 0.5;
			S.ws = f.toFixed(3);
			mid.style.setProperty('--ws', S.ws);
			label = `${Math.round(f * 100)} / ${Math.round((1 - f) * 100)}`;
		} else {
			let w = key === 'wl' ? ev.clientX : innerWidth - ev.clientX;
			const snap = SNAP.find((p) => Math.abs(p - w) < 16);
			if (snap) w = snap;
			w = Math.max(160, Math.min(560, Math.round(w)));
			S[key] = String(w);
			app.style.setProperty(`--${key}`, `${w}px`);
			label = w < 200 ? `${w} dp · let go to fold to a rail` : `${w} dp${snap ? ' · snapped' : ''}${w < 300 ? ' · compact rows' : w > 400 ? ' · wide' : ''}`;
		}
		badge.textContent = label;
		badge.style.left = `${ev.clientX}px`;
	};
	const up = () => {
		h.removeEventListener('pointermove', move);
		delete app.dataset.dragging;
		badge.remove();
		if (key !== 'ws' && Number(S[key]) < 200) {
			localStorage.setItem(`gj.tab.${key}.last`, '320');
			S[key] = '72';
			draw();
		} else {
			save();
			redrawSwitcher();
		}
	};
	h.addEventListener('pointermove', move);
	h.addEventListener('pointerup', up, { once: true });
	h.addEventListener('pointercancel', up, { once: true });
});

// A folded rail's edge can be dragged out to dock the panel again.
app.addEventListener('pointerdown', (e) => {
	const r = e.target.closest('.tb-rail');
	if (!r || e.target.closest('button') || S.layout !== 'dock-lr') return;
	const key = r.dataset.side === 'l' ? 'wl' : 'wr';
	S[key] = '280';
	draw();
});

addEventListener('resize', redrawSwitcher);
draw();
document.documentElement.dataset.ready = '1';
