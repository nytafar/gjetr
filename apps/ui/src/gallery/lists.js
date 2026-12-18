// The two panels: agents (right) and workspace (left). Both carry the machine chips, with one selection
// between them. The agents panel has four ready-made arrangements, and each really rearranges the data.
// In the gallery the data is the fixture; in the phone app (`?embed=1&live=1`) it is the app's `world` over
// the shell bridge (src/shell), the choices are the app's prefs, and a tap, a long press or a button tells
// the app what to do (design 07, F3a).
//
// What the frame puts in a panel (#10) comes as the app's `panel`, or in the gallery as `?pin=dock|undock`
// and `?call=1`: the pin at the end of the header, and the call on the row of the line it is on (a Chief of
// Staff's spot), drawn by the voice strip in its row placement. The page does not know whether it is docked;
// it lays itself out by its own width (container queries in ui.css), so it is the same docked, overlaid, in
// the app's WebView or in Obsidian.
import { AGENTS, COS, MACHINES, SHELLS, SPACES } from './fixture.js';
import { icon } from './icons.js';
import { applyTheme, counts, esc, galleryBar, pick, row, setPick, useLive, voiceStrip } from './lib.js';
import { NO_SPACE, PRESETS, agentRows, findAgents, groupsOf, machineNote, orderRows, presetFor, stateKey, stepFrom } from '../shell/model.ts';
import { startLive } from '../shell/live.ts';
import { focusList, keepFocus, pageKeys } from './keys.js';
import { newAgentSheet, rowMenu } from './sheets.js';
import { badgeFor, usageButton, usageScene } from './usageKit.js';
import { dockAfter, usageDockFrom } from './usageLayouts.js';
import { usageChoice, usagePref, usagePrefs } from './usagePrefs.js';

/** The usage choices a list's gallery bar offers, from usagePrefs' list. */
const USAGE_BAR = [['usageDock', 'usage'], ['usageSide', 'usage in']].map(([id, label]) => {
	const p = usagePref(id);
	return { name: id, label, options: p.options.map(([v, t]) => [v, t.toLowerCase()]), value: () => usageChoice(pick, id) };
});

/**
 * Usage (design 10): what a panel draws it from. In the app the world's `usage` (absent or empty: no dock and a
 * plain gauge) and `link`; in the gallery the live picture.
 */
const usageOf = (live) => (live ? { usage: live.data?.usage, link: live.data?.link ?? 'up' } : usageScene());

/**
 * The dock at the foot of the panel it was put in (Settings → Usage: which panel, and how much it shows). A tap
 * on the folded dock opens it and the chevron folds it (usageLayouts `dockAfter`), on the spot: the choice in
 * Settings is not changed, and a new choice starts from itself again.
 */
const dockState = { base: null, look: null };
function usageFoot(side, live) {
	const p = usagePrefs(pick);
	if (p.usageSide !== side) return '';
	if (dockState.base !== p.usageDock) Object.assign(dockState, { base: p.usageDock, look: null });
	return usageDockFrom(p, { ...usageOf(live), look: dockState.look ?? p.usageDock });
}

/** Opens or folds the dock for a tap in it; true when the tap was the dock's. */
function dockTap(target) {
	const t = target.closest('[data-dock-open], [data-dock-fold]');
	if (!t) return false;
	const p = usagePrefs(pick);
	dockState.look = dockAfter(p, dockState.look ?? p.usageDock, t.dataset.dockFold !== undefined ? 'fold' : 'open');
	return true;
}

const query = new URLSearchParams(location.search);
const isLive = query.get('live') === '1';

/** The gallery's stand-in for the app's `panel`: the pin it offers, and a call to the Chief of Staff on its spot. */
const GALLERY_PANEL = {
	pin: query.get('pin') === 'dock' || query.get('pin') === 'undock' ? query.get('pin') : null,
	voice: query.get('call') ? { lineId: 'cos', state: 'speaking', time: '3:12', elsewhere: true, caption: { you: false, text: 'Sent. "design round 2" got the message and is working on the key rail now.' } } : null,
};
const panelOf = (live) => (live ? live.panel ?? { pin: null, voice: null } : GALLERY_PANEL);

/** The pin at the end of a panel's header, when the frame offers one. */
function pinButton(pin) {
	if (!pin) return '';
	const label = pin === 'dock' ? 'Dock the panel' : 'Undock the panel';
	return `<button class="gj-iconbtn gj-pin" data-pin aria-label="${label}" title="${pin === 'dock' ? 'Dock' : 'Undock'}">${icon(pin === 'dock' ? 'pin' : 'pin-off', 's')}</button>`;
}

/**
 * A line's spot at the head of the agents list: its row and call button, or, while the call is on that line,
 * the voice strip as a row of its own. Nothing here is special to the Chief of Staff but the spot.
 */
function spot(c, current, voice) {
	if (voice && c.lineId && voice.lineId === c.lineId) {
		const caption = voice.caption ? `<b>${esc(voice.caption.you ? 'You' : c.name)}</b> ${esc(voice.caption.text)}` : '';
		return `<div class="gj-cos" data-line="${esc(c.lineId)}" data-on-call>${voiceStrip({ state: voice.state, line: c.name, time: voice.time ?? '', caption, elsewhere: voice.elsewhere }, { row: c })}</div>`;
	}
	return `<div class="gj-cos"${c.lineId ? ` data-line="${esc(c.lineId)}"` : ''}>${row(c, { selected: c.key === current })}<button class="gj-callbtn"${c.lineId ? ` data-call="${esc(c.lineId)}"` : ''} aria-label="Call ${esc(c.name)}">${icon('phone', 's')}</button></div>`;
}

/** The fixture in the lists' shape (src/shell/model.ts). `?machines=1` is the one-machine case. */
function fixtureData() {
	const one = pick('machines', '3') === '1';
	const machines = one ? MACHINES.slice(0, 1) : MACHINES;
	const names = new Set(machines.map((m) => m.name));
	const entry = (x) => ({ ...x, key: `term:${x.addr}`, parent: x.parent ? (x.machine === 'xl' ? x.parent : `${x.machine}/${x.parent}`) : undefined });
	return {
		machines,
		spaces: SPACES.filter((s) => names.has(s.machine)).map((s) => ({ id: s.id, name: s.id, folder: s.folder, machines: [s.machine], tabs: s.tabs.map((t) => ({ id: t, name: t })) })),
		agents: AGENTS.filter((x) => names.has(x.machine)).map(entry),
		shells: SHELLS.filter((x) => names.has(x.machine)).map(entry),
		cos: [{ ...COS, key: 'line:cos', lineId: 'cos' }],
		current: null,
	};
}

/** The machines in play, the one chosen, and whether rows show their machine (All, more than one). */
function world(data) {
	const one = data.machines.length <= 1;
	const names = new Set(data.machines.map((m) => m.name));
	const picked = one ? 'all' : pick('machine', 'all');
	const chosen = picked === 'all' || names.has(picked) ? picked : 'all';
	const inView = (x) => names.has(x.machine) && (chosen === 'all' || x.machine === chosen);
	return { one, machines: data.machines, chosen, inView, multi: !one && chosen === 'all' };
}

function machineChips(w, agents) {
	if (w.one) return '';
	const chip = (value, label, list, offline) =>
		`<button class="gj-chip" data-machine="${esc(value)}" aria-pressed="${String(w.chosen === value)}"${offline ? ' data-offline' : ''}>${offline ? icon('wifi-off', 'xs') : ''}${esc(label)}${counts(list)}</button>`;
	return (
		'<div class="gj-chips" role="group" aria-label="Machine">' +
		chip('all', 'All', agents) +
		w.machines.map((m) => chip(m.name, m.name, agents.filter((x) => x.machine === m.name), m.state === 'unreachable')).join('') +
		'</div>'
	);
}

/**
 * The compact header (the `filters` setting's menus, and auto's on a narrow panel): one row of menu buttons
 * in place of the machine chips and the arrange row. Each is a native select under its own face, so the
 * device's own picker opens. [arrange]: the arrange choices and the one picked (the agents panel only).
 */
function filterMenus(w, agents, arrange) {
	const plain = (html) => html.replace(/<span class="gj-n" data-state="(\w+)">(\d+)<\/span>/g, (_, s, n) => ` ${s === 'done' ? '✓' : '!'}${n}`);
	const menu = (name, label, face, options) =>
		`<label class="gj-menu"><span class="gj-menu-face">${face}</span>${icon('chevron-down', 'xs')}` +
		`<select data-pick="${name}" aria-label="${label}">${options.map(([v, text, on]) => `<option value="${esc(v)}"${on ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select></label>`;
	const machines = w.one
		? ''
		: menu(
				'machine',
				'Machine',
				`${esc(w.chosen === 'all' ? 'All machines' : w.chosen)}${counts(w.chosen === 'all' ? agents : agents.filter((x) => x.machine === w.chosen))}`,
				[['all', `All machines${plain(counts(agents))}`, w.chosen === 'all'], ...w.machines.map((m) => [m.name, `${m.name}${plain(counts(agents.filter((x) => x.machine === m.name)))}${m.state === 'unreachable' ? ' (unreachable)' : ''}`, w.chosen === m.name])],
			);
	const order = arrange ? menu('preset', 'Arrange by', esc(PRESETS[arrange.preset].label), arrange.keys.map((k) => [k, PRESETS[k].label, k === arrange.preset])) : '';
	return machines || order ? `<div class="gj-menus">${machines}${order}</div>` : '';
}

/** The header's mode on [stage]: menus, chips, or auto (menus on a narrow panel, ui.css). */
const filtersMode = (stage) => {
	stage.dataset.filters = pick('filters', 'auto');
};

function groupHead(g, collapsed, showCounts) {
	return (
		`<button class="gj-group-head" data-group="${esc(g.key)}" aria-expanded="${String(!collapsed)}"${g.state ? ` data-state="${g.state}"` : ''}>` +
		icon('chevron-down', 's', 'gj-chev') +
		`<span class="gj-group-name">${esc(g.title)}</span><span class="gj-group-sub">${esc(g.sub ?? '')}</span>` +
		(showCounts ? counts(g.items) : '') +
		`<span class="gj-n-total">${g.items.length}</span></button>`
	);
}

const notifyOn = () => pick('notify', 'on') !== 'off';

/** Groups folded by the reader: per panel, kept in the page (the app's WebView keeps storage). */
function foldState(name, initial) {
	const key = `gj.fold.${name}`;
	let saved = null;
	if (isLive) {
		try {
			saved = JSON.parse(localStorage.getItem(key) ?? 'null');
		} catch {
			saved = null;
		}
	}
	const set = new Set(Array.isArray(saved) ? saved : initial);
	const save = () => {
		if (!isLive) return;
		try {
			localStorage.setItem(key, JSON.stringify([...set]));
		} catch {
			/* no storage */
		}
	};
	return {
		has: (k) => set.has(k),
		toggle: (k) => {
			if (set.has(k)) set.delete(k);
			else set.add(k);
			save();
		},
		clear: () => set.clear(),
	};
}

/**
 * The panel in the app: drawn when the app has sent both the world and the prefs, and from then on each time
 * either changes. Taps on rows and buttons go to the app; a long press on a row opens its menu, and New agent
 * its sheet, both the page's own (sheets.js), asking the host through the app.
 * Returns the data source, or null in the gallery.
 * [keys]: what the panel does with the app's `focus` and `step`, and the search Escape closes.
 */
function connect(stage, draw, onPanel = draw, keys = {}) {
	if (!isLive) return null;
	// In the app a long press is a row's menu: no text selection or callout under the finger.
	document.documentElement.classList.add('gj-press');
	const live = startLive((kind, m) => {
		if (kind === 'focus') return m.what === 'find' && keys.find ? keys.find.open() : void focusList(stage);
		if (kind === 'step') return keys.step?.(m);
		if (live.data && live.prefs) {
			// The call's time moves every second: a page that can redraw only the call's row does.
			if (kind === 'panel' && document.documentElement.dataset.ready === '1') return onPanel();
			document.getElementById('gal')?.remove();
			applyTheme();
			draw();
			document.documentElement.dataset.ready = '1';
			reportZones(stage, live);
		}
	});
	if (!live) return null;
	useLive(live);
	const menuOf = (key) => {
		const d = live.data;
		const entry = d && [...d.agents, ...d.shells, ...d.cos].find((x) => x.key === key);
		if (entry) rowMenu(live, entry);
	};
	pageKeys(stage, { list: true, find: keys.find, menu: menuOf, back: () => (live.onBack ? live.onBack() : live.post({ v: 1, t: 'go', to: 'back' })) });
	// A long press is the row's menu; the click that ends it is not also an open.
	let timer = 0;
	let pressed = null;
	let longPressed = false;
	stage.addEventListener('pointerdown', (e) => {
		const t = e.target.closest('.gj-row[data-key]');
		longPressed = false;
		if (!t) return;
		pressed = { key: t.dataset.key, x: e.clientX, y: e.clientY };
		clearTimeout(timer);
		timer = setTimeout(() => {
			longPressed = true;
			const key = pressed.key;
			pressed = null;
			menuOf(key);
		}, 500);
	});
	const cancel = () => {
		clearTimeout(timer);
		pressed = null;
	};
	stage.addEventListener('pointermove', (e) => {
		if (pressed && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 10) cancel();
	});
	stage.addEventListener('pointerup', cancel);
	stage.addEventListener('pointercancel', cancel);
	stage.addEventListener('contextmenu', (e) => {
		e.preventDefault();
		// A mouse's right button; a finger's long press comes here too, and has its own timer above.
		const t = e.pointerType === 'mouse' && e.target.closest('.gj-row[data-key]');
		if (!t) return;
		cancel();
		menuOf(t.dataset.key);
	});
	stage.addEventListener(
		'click',
		(e) => {
			if (longPressed) {
				longPressed = false;
				e.stopPropagation();
				e.preventDefault();
				return;
			}
			const t = e.target.closest('[data-pin], [data-place="row"] :is([data-mute], [data-hold], .gj-end, .gj-strip-id), [data-call], [data-new-agent], [data-go], .gj-row[data-key]');
			if (!t) return;
			e.stopPropagation();
			e.preventDefault();
			if (t.dataset.pin !== undefined) live.post({ v: 1, t: 'pin' });
			else if (t.closest('[data-place="row"]')) {
				const act = t.dataset.mute !== undefined ? 'mute' : t.dataset.hold !== undefined ? 'hold' : t.matches('.gj-end') ? 'hangUp' : 'open';
				live.post({ v: 1, t: 'voice', act });
			} else if (t.dataset.call) live.post({ v: 1, t: 'call', lineId: t.dataset.call });
			else if (t.dataset.newAgent !== undefined) newAgentSheet(live, t.dataset.newAgent || undefined);
			else if (t.dataset.go) live.post({ v: 1, t: 'go', to: t.dataset.go });
			else live.post({ v: 1, t: 'open', key: t.dataset.key });
		},
		true,
	);
	addEventListener('resize', () => reportZones(stage, live));
	return live;
}

/** One element from HTML. */
function fragment(html) {
	const t = document.createElement('template');
	t.innerHTML = html;
	return t.content.firstElementChild;
}

/** Tells the app where a sideways drag is the page's: the chip row, when it is wider than the panel. */
let lastZones = '';
function reportZones(stage, live) {
	const rects = [...stage.querySelectorAll('.gj-chips')]
		.filter((el) => el.scrollWidth > el.clientWidth + 1)
		.map((el) => {
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
		});
	const key = JSON.stringify(rects);
	if (key === lastZones) return;
	lastZones = key;
	live.post({ v: 1, t: 'zones', rects });
}

export function agentsPage(stage) {
	const collapsed = foldState('agents', ['idle', 'off']);
	let live = null;
	let drawnPin = null;
	/** The rows as they stand, for the app's `step`: the list's order, and who in it waits for the reader. */
	let order = { shown: [], waiting: [] };
	/** The search (the app's `focus` `find`): null when closed, else what is typed. */
	let finding = null;
	const data = () => (live ? live.data : fixtureData());

	const drawFound = (d) => {
		const badge = badgeFor(d.usage);
		const found = findAgents(d, finding);
		stage.querySelector('.gj-panel-list').innerHTML = found.map((x) => row(x, { machine: d.machines.length > 1, badge: badge(x), selected: x.key === d.current })).join('') || '<div class="gj-empty">No agent by that name.</div>';
	};

	const draw = () => keepFocus(stage, () => {
		// While searching only the rows are drawn again: the field keeps its text, its caret and an IME's marks.
		if (finding !== null && stage.querySelector('[data-find]')) return drawFound(data());
		const d = data();
		const w = world(d);
		// The CoS's TUI is no row of its own (its spot stands for it), but stays a parent its workers name.
		const all = agentRows(d);
		const list = all.filter(w.inView);
		// By machine only makes sense under All; with one machine in view the panel falls back to Needs me.
		const preset = presetFor(pick('preset', 'needs'), w.multi);
		const { group, sort } = PRESETS[preset];
		const rowOpts = { machine: w.multi && group !== 'machine' };
		const badge = badgeFor(d.usage);

		const keys = Object.keys(PRESETS).filter((k) => k !== 'machine' || w.multi);
		const controls = `<div class="gj-seg gj-arrange" role="group" aria-label="Arrange by">${keys.map((k) => `<button data-preset="${k}" aria-pressed="${String(preset === k)}">${PRESETS[k].label}</button>`).join('')}</div>`;

		order = { shown: [], waiting: [] };
		const groups = groupsOf(list, group, d)
			.map((g) => {
				const isCollapsed = collapsed.has(g.key);
				const placed = orderRows(g.items, sort, d.agents);
				order.waiting.push(...placed.filter((p) => stateKey(p.entry) === 'wait').map((p) => p.entry.key));
				if (!isCollapsed) order.shown.push(...placed.map((p) => p.entry.key));
				const rows = isCollapsed ? '' : placed.map((p) => row(p.entry, { ...rowOpts, badge: badge(p.entry), child: p.child, parentName: p.parentName, selected: p.entry.key === d.current })).join('');
				return (g.title === null ? '' : groupHead(g, isCollapsed, group !== 'state')) + rows;
			})
			.join('');

		const panel = panelOf(live);
		const cos = d.cos.map((c) => spot(c, d.current, panel.voice)).join('');
		drawnPin = panel.pin;

		stage.dataset.side = 'right';
		filtersMode(stage);
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = pick('density', 'roomy');
		const listEl = stage.querySelector('.gj-panel-list');
		const scroll = listEl ? listEl.scrollTop : 0;
		const chipsEl = stage.querySelector('.gj-chips');
		const chipScroll = chipsEl ? chipsEl.scrollLeft : 0;
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Agents">' +
			`<header class="gj-panel-head"><h1 class="gj-panel-title">Agents</h1><span class="gj-panel-sum">${counts(list)}</span>` +
			// Quiet by choice should not look like "nothing needs me": the muted bell says why the phone is silent.
			(notifyOn() ? '' : `<span class="gj-quiet">${icon('bell-off', 'xs')}Notifications off</span>`) +
			pinButton(panel.pin) +
			'</header>' +
			(finding === null ? machineChips(w, all) + controls + filterMenus(w, all, { keys, preset }) : `<div class="gj-find"><input class="gj-set-input" data-find type="text" placeholder="Find an agent" aria-label="Find an agent" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(finding)}"></div>`) +
			'<div class="gj-panel-list">' +
			cos +
			(groups || '<div class="gj-empty">No agents here.</div>') +
			'</div>' +
			usageFoot('agents', live) +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
		const chipsNow = stage.querySelector('.gj-chips');
		if (chipsNow) chipsNow.scrollLeft = chipScroll;
		if (finding !== null) drawFound(d);
	});

	const find = {
		open() {
			finding ??= '';
			if (!stage.querySelector('[data-find]')) draw();
			const el = stage.querySelector('[data-find]');
			el.focus();
			el.select();
		},
		/** True when it was open. */
		close() {
			if (finding === null) return false;
			finding = null;
			draw();
			return true;
		},
	};
	stage.addEventListener('input', (e) => {
		if (!e.target.matches('[data-find]')) return;
		finding = e.target.value;
		drawFound(data());
	});
	stage.addEventListener('keydown', (e) => {
		if (e.key !== 'Enter' || e.isComposing || !e.target.matches('[data-find]')) return;
		e.preventDefault();
		stage.querySelector('.gj-panel-list .gj-row')?.click();
	});
	const step = (m) => {
		const key = stepFrom(m.waiting ? order.waiting : order.shown, live.data?.current ?? null, m.by, m.waiting);
		if (key) live.post({ v: 1, t: 'open', key });
	};

	stage.addEventListener('click', (e) => {
		if (dockTap(e.target)) return draw();
		const t = e.target.closest('[data-machine], [data-preset], [data-group]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.preset) setPick('preset', t.dataset.preset);
		else if (t.dataset.group) collapsed.toggle(t.dataset.group);
		draw();
	});
	stage.addEventListener('change', (e) => {
		const t = e.target.closest('select[data-pick]');
		if (!t) return;
		setPick(t.dataset.pick, t.value);
		draw();
	});

	// A new `panel` with the same pin only moves the call: redraw the spots, not the list.
	const drawPanel = () => {
		const panel = panelOf(live);
		if (panel.pin !== drawnPin) return draw();
		const d = data();
		for (const c of d.cos) stage.querySelector(`.gj-cos[data-line="${CSS.escape(c.lineId ?? '')}"]`)?.replaceWith(fragment(spot(c, d.current, panel.voice)));
	};

	live = connect(stage, draw, drawPanel, { find, step });
	// Opening a row ends the search.
	stage.addEventListener('click', (e) => finding !== null && e.target.closest('.gj-row[data-key]') && find.close(), true);
	if (live) return;
	galleryBar(
		'Agents (right panel)',
		[
			{ name: 'machines', label: 'machines', options: [['3', 'three'], ['1', 'one']], value: () => pick('machines', '3') },
			{ name: 'notify', label: 'notifications', options: [['on', 'on'], ['off', 'off']], value: () => pick('notify', 'on') },
			...USAGE_BAR,
		],
		draw,
	);
	if (pick('open', '') === 'all') collapsed.clear();
	draw();
}

export function workspacePage(stage) {
	const collapsed = foldState('workspace', []);
	let live = null;
	let redraw = null;
	const data = () => (live ? live.data : fixtureData());

	const draw = () => keepFocus(stage, () => {
		const d = data();
		const terminals = [...d.agents, ...d.shells];
		const badge = badgeFor(d.usage);
		const termRow = (x, indent) => row(x, { where: false, badge: badge(x), selected: x.key === d.current }).replace('class="gj-row"', `class="gj-row"${indent ? ' data-indent' : ''}`);
		const w = world(d);
		const shown = w.machines.filter((m) => w.chosen === 'all' || m.name === w.chosen);
		const body = shown
			.map((m) => {
				const mine = terminals.filter((x) => x.machine === m.name);
				const mKey = `m:${m.name}`;
				const mHead = w.multi
					? `<button class="gj-group-head" data-level="machine" data-group="${esc(mKey)}" aria-expanded="${String(!collapsed.has(mKey))}">${icon('chevron-down', 's', 'gj-chev')}${icon(m.state === 'unreachable' ? 'wifi-off' : 'server', 's')}<span class="gj-group-name">${esc(m.name)}</span><span class="gj-group-sub">${esc(machineNote(m))}</span>${counts(mine)}</button>`
					: '';
				if (w.multi && collapsed.has(mKey)) return mHead;
				const spaces = d.spaces
					.filter((s) => s.machines.includes(m.name))
					.map((s) => {
						const inSpace = mine.filter((x) => x.space === s.id);
						const key = `s:${s.id}`;
						const head =
							'<div class="gj-group-line">' +
							`<button class="gj-group-head" data-group="${esc(key)}" aria-expanded="${String(!collapsed.has(key))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">${esc(s.name)}</span><span class="gj-group-sub">${esc(s.folder)}</span>${counts(inSpace)}</button>` +
							`<button class="gj-iconbtn" data-new-agent="${esc(s.id)}" aria-label="New agent in ${esc(s.name)}">${icon('plus', 's')}</button></div>`;
						if (collapsed.has(key)) return head;
						const tabs = s.tabs
							.map((tab, i) => {
								const order = tab.terminals;
								const inTab = inSpace.filter((x) => x.tab === tab.id);
								if (order) inTab.sort((a, b) => order.indexOf(a.addr) - order.indexOf(b.addr));
								if (!inTab.length) return '';
								// A tab with one terminal is that terminal; only a split tab gets a heading.
								if (inTab.length === 1) return termRow(inTab[0], false);
								return `<div class="gj-subhead">${esc(tab.name || `tab ${i + 1}`)}</div>${inTab.map((x) => termRow(x, true)).join('')}`;
							})
							.join('');
						return head + tabs;
					})
					.join('');
				const loose = mine.filter((x) => !x.space || !d.spaces.some((s) => s.id === x.space));
				const looseKey = `u:${m.name}`;
				const looseHtml = loose.length
					? `<button class="gj-group-head" data-group="${esc(looseKey)}" aria-expanded="${String(!collapsed.has(looseKey))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">${NO_SPACE}</span><span class="gj-group-sub"></span>${counts(loose)}</button>` +
						(collapsed.has(looseKey) ? '' : loose.map((x) => row(x, { where: false, badge: badge(x), fallback: x.cwd, selected: x.key === d.current })).join(''))
					: '';
				return mHead + spaces + looseHtml;
			})
			.join('');

		const on = notifyOn();
		stage.dataset.side = 'left';
		filtersMode(stage);
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = 'tight';
		const listEl = stage.querySelector('.gj-panel-list');
		const scroll = listEl ? listEl.scrollTop : 0;
		const chipsEl = stage.querySelector('.gj-chips');
		const chipScroll = chipsEl ? chipsEl.scrollLeft : 0;
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Workspace">' +
			`<header class="gj-panel-head"><h1 class="gj-panel-title">Workspace</h1><span class="gj-panel-sum"></span>${pinButton(panelOf(live).pin)}</header>` +
			machineChips(w, d.agents) +
			filterMenus(w, d.agents, null) +
			`<div class="gj-panel-list">${body || (live ? '<div class="gj-empty">No terminals here.</div>' : '')}</div>` +
			// The foot: the one thing you come here to start, then the two things you set. The bell is a switch
			// for every notification at once; what is sent when it is on lives in Settings.
			usageFoot('workspace', live) +
			`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent aria-label="New agent">${icon('plus', 's')}<span>New agent</span></button>` +
			usageButton(usageChoice(pick, 'usageDock') === 'off', usageOf(live).usage) +
			`<button class="gj-iconbtn gj-bell" data-notify role="switch" aria-checked="${String(on)}" aria-label="Notifications">${icon(on ? 'bell' : 'bell-off')}</button>` +
			`<a class="gj-iconbtn" href="settings.html" data-go="settings" aria-label="Settings">${icon('settings')}</a></footer>` +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
		const chipsNow = stage.querySelector('.gj-chips');
		if (chipsNow) chipsNow.scrollLeft = chipScroll;
	});

	stage.addEventListener('click', (e) => {
		if (dockTap(e.target)) return draw();
		const t = e.target.closest('[data-machine], [data-group], [data-notify]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.notify !== undefined) setPick('notify', notifyOn() ? 'off' : 'on');
		else collapsed.toggle(t.dataset.group);
		redraw?.();
		draw();
	});
	stage.addEventListener('change', (e) => {
		const t = e.target.closest('select[data-pick]');
		if (!t) return;
		setPick(t.dataset.pick, t.value);
		redraw?.();
		draw();
	});

	live = connect(stage, draw);
	if (live) return;
	redraw = galleryBar(
		'Workspace (left panel)',
		[
			{ name: 'machines', label: 'machines', options: [['3', 'three'], ['1', 'one']], value: () => pick('machines', '3') },
			{ name: 'notify', label: 'notifications', options: [['on', 'on'], ['off', 'off']], value: () => pick('notify', 'on') },
			...USAGE_BAR,
		],
		draw,
	);
	draw();
}
