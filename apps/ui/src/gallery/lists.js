// The two panels: agents (right) and workspace (left). Both carry the machine chips, with one selection
// between them. The agents panel has four ready-made arrangements, and each really rearranges the data.
// In the gallery the data is the fixture; in the phone app (`?embed=1&live=1`) it is the app's `world` over
// the shell bridge (src/shell), the choices are the app's prefs, and a tap, a long press or a button tells
// the app what to do (design 07, F3a).
import { AGENTS, COS, MACHINES, SHELLS, SPACES } from './fixture.js';
import { icon, AGENT_KINDS } from './icons.js';
import { applyTheme, counts, esc, galleryBar, pick, row, setPick, useLive } from './lib.js';
import { NO_SPACE, PRESETS, groupsOf, machineNote, orderRows, presetFor } from '../shell/model.ts';
import { startLive } from '../shell/live.ts';

const query = new URLSearchParams(location.search);
const isLive = query.get('live') === '1';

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
 * either changes. Taps on rows and buttons go to the app; a long press on a row asks for its actions.
 * Returns the data source, or null in the gallery.
 */
function connect(stage, draw) {
	if (!isLive) return null;
	const live = startLive(() => {
		if (live.data && live.prefs) {
			document.getElementById('gal')?.remove();
			applyTheme();
			draw();
			document.documentElement.dataset.ready = '1';
			reportZones(stage, live);
		}
	});
	if (!live) return null;
	useLive(live);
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
			live.post({ v: 1, t: 'menu', key: pressed.key });
			pressed = null;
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
	stage.addEventListener('contextmenu', (e) => e.preventDefault());
	stage.addEventListener(
		'click',
		(e) => {
			if (longPressed) {
				longPressed = false;
				e.stopPropagation();
				e.preventDefault();
				return;
			}
			const t = e.target.closest('[data-call], [data-new-agent], [data-go], .gj-row[data-key]');
			if (!t) return;
			e.stopPropagation();
			e.preventDefault();
			if (t.dataset.call) live.post({ v: 1, t: 'call', lineId: t.dataset.call });
			else if (t.dataset.newAgent !== undefined) live.post(t.dataset.newAgent ? { v: 1, t: 'newAgent', space: t.dataset.newAgent } : { v: 1, t: 'newAgent' });
			else if (t.dataset.go) live.post({ v: 1, t: 'go', to: t.dataset.go });
			else live.post({ v: 1, t: 'open', key: t.dataset.key });
		},
		true,
	);
	addEventListener('resize', () => reportZones(stage, live));
	return live;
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
	const data = () => (live ? live.data : fixtureData());

	const draw = () => {
		const d = data();
		const w = world(d);
		const all = d.agents;
		const list = all.filter(w.inView);
		// By machine only makes sense under All; with one machine in view the panel falls back to Needs me.
		const preset = presetFor(pick('preset', 'needs'), w.multi);
		const { group, sort } = PRESETS[preset];
		const rowOpts = { machine: w.multi && group !== 'machine' };

		const keys = Object.keys(PRESETS).filter((k) => k !== 'machine' || w.multi);
		const controls = `<div class="gj-seg" role="group" aria-label="Arrange by">${keys.map((k) => `<button data-preset="${k}" aria-pressed="${String(preset === k)}">${PRESETS[k].label}</button>`).join('')}</div>`;

		const groups = groupsOf(list, group, d)
			.map((g) => {
				const isCollapsed = collapsed.has(g.key);
				const rows = isCollapsed ? '' : orderRows(g.items, sort, all).map((p) => row(p.entry, { ...rowOpts, child: p.child, parentName: p.parentName, selected: p.entry.key === d.current })).join('');
				return (g.title === null ? '' : groupHead(g, isCollapsed, group !== 'state')) + rows;
			})
			.join('');

		const cos = d.cos
			.map((c) => `<div class="gj-cos">${row(c, { selected: c.key === d.current })}<button class="gj-callbtn"${c.lineId ? ` data-call="${esc(c.lineId)}"` : ''} aria-label="Call the Chief of Staff">${icon('phone', 's')}</button></div>`)
			.join('');

		stage.dataset.side = 'right';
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
			'</header>' +
			machineChips(w, all) +
			controls +
			'<div class="gj-panel-list">' +
			cos +
			(groups || '<div class="gj-empty">No agents here.</div>') +
			'</div>' +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
		const chipsNow = stage.querySelector('.gj-chips');
		if (chipsNow) chipsNow.scrollLeft = chipScroll;
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-preset], [data-group]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.preset) setPick('preset', t.dataset.preset);
		else if (t.dataset.group) collapsed.toggle(t.dataset.group);
		draw();
	});

	live = connect(stage, draw);
	if (live) return;
	galleryBar(
		'Agents (right panel)',
		[
			{ name: 'machines', label: 'machines', options: [['3', 'three'], ['1', 'one']], value: () => pick('machines', '3') },
			{ name: 'notify', label: 'notifications', options: [['on', 'on'], ['off', 'off']], value: () => pick('notify', 'on') },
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
	const kindLabel = (x) => AGENT_KINDS[x.agent]?.label ?? x.agent ?? 'Shell';

	const draw = () => {
		const d = data();
		const terminals = [...d.agents, ...d.shells];
		const termRow = (x, indent) => row(x, { where: false, fallback: kindLabel(x), selected: x.key === d.current }).replace('class="gj-row"', `class="gj-row"${indent ? ' data-indent' : ''}`);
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
						(collapsed.has(looseKey) ? '' : loose.map((x) => row(x, { where: false, fallback: x.cwd, selected: x.key === d.current })).join(''))
					: '';
				return mHead + spaces + looseHtml;
			})
			.join('');

		const on = notifyOn();
		stage.dataset.side = 'left';
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = 'tight';
		const listEl = stage.querySelector('.gj-panel-list');
		const scroll = listEl ? listEl.scrollTop : 0;
		const chipsEl = stage.querySelector('.gj-chips');
		const chipScroll = chipsEl ? chipsEl.scrollLeft : 0;
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Workspace">' +
			'<header class="gj-panel-head"><h1 class="gj-panel-title">Workspace</h1></header>' +
			machineChips(w, d.agents) +
			`<div class="gj-panel-list">${body || (live ? '<div class="gj-empty">No terminals here.</div>' : '')}</div>` +
			// The foot: the one thing you come here to start, then the two things you set. The bell is a switch
			// for every notification at once; what is sent when it is on lives in Settings.
			`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent>${icon('plus', 's')}New agent</button>` +
			`<button class="gj-iconbtn gj-bell" data-notify role="switch" aria-checked="${String(on)}" aria-label="Notifications">${icon(on ? 'bell' : 'bell-off')}</button>` +
			`<a class="gj-iconbtn" href="settings.html" data-go="settings" aria-label="Settings">${icon('settings')}</a></footer>` +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
		const chipsNow = stage.querySelector('.gj-chips');
		if (chipsNow) chipsNow.scrollLeft = chipScroll;
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-group], [data-notify]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.notify !== undefined) setPick('notify', notifyOn() ? 'off' : 'on');
		else collapsed.toggle(t.dataset.group);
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
		],
		draw,
	);
	draw();
}
