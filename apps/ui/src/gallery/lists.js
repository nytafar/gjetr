// The two panels: agents (right) and workspace (left). Both carry the machine chips, with one selection
// between them. The agents panel has four ready-made arrangements, and each really rearranges the fixture.
import { AGENTS, COS, MACHINES, SHELLS, SPACES } from './fixture.js';
import { icon, AGENT_KINDS } from './icons.js';
import { counts, esc, galleryBar, pick, row, setPick } from './lib.js';

const RANK = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 };
const rank = (x) => (x.offline ? 5 : RANK[x.state]);
const SORTERS = {
	attention: (x, y) => rank(x) - rank(y) || x.min - y.min,
	recent: (x, y) => x.min - y.min,
};
const STATE_GROUPS = [
	['wait', 'Needs you', 'blocked'],
	['done', 'Done', 'done'],
	['work', 'Working', 'working'],
	['idle', 'Idle', ''],
	['off', 'Unreachable', ''],
];
const stateKey = (x) => (x.offline ? 'off' : x.state === 'blocked' || x.state === 'error' ? 'wait' : x.state === 'done' ? 'done' : x.state === 'working' ? 'work' : 'idle');
const NO_SPACE = 'No space';

/** The arrangements. The panel remembers the last one picked. */
const PRESETS = {
	needs: { label: 'Needs me', group: 'state', sort: 'attention' },
	space: { label: 'Space', group: 'space', sort: 'attention' },
	machine: { label: 'Machine', group: 'machine', sort: 'attention' },
	recent: { label: 'Recent', group: 'none', sort: 'recent' },
};

const machineNote = (m) => (m.state === 'local' ? 'this machine' : m.state === 'unreachable' ? `unreachable · ${m.why}` : 'connected');

/** The machines in play: `?machines=1` is the one-machine case, where the chips and by-machine go away. */
function world() {
	const one = pick('machines', '3') === '1';
	const machines = one ? MACHINES.slice(0, 1) : MACHINES;
	const names = new Set(machines.map((m) => m.name));
	const picked = one ? 'all' : pick('machine', 'all');
	const chosen = picked === 'all' || names.has(picked) ? picked : 'all';
	const inView = (x) => names.has(x.machine) && (chosen === 'all' || x.machine === chosen);
	return { one, machines, chosen, inView, multi: !one && chosen === 'all' };
}

function machineChips(w, agents) {
	if (w.one) return '';
	const chip = (value, label, list, offline) =>
		`<button class="gj-chip" data-machine="${value}" aria-pressed="${String(w.chosen === value)}"${offline ? ' data-offline' : ''}>${offline ? icon('wifi-off', 'xs') : ''}${esc(label)}${counts(list)}</button>`;
	return (
		'<div class="gj-chips" role="group" aria-label="Machine">' +
		chip('all', 'All', agents) +
		w.machines.map((m) => chip(m.name, m.name, agents.filter((x) => x.machine === m.name), m.state === 'unreachable')).join('') +
		'</div>'
	);
}

/** Groups of agents under one grouping, most urgent group first. */
function groupsOf(list, group) {
	if (group === 'none') return [{ key: 'all', title: null, items: list }];
	if (group === 'state') {
		return STATE_GROUPS.map(([key, title, state]) => ({ key, title, state, items: list.filter((x) => stateKey(x) === key) })).filter((g) => g.items.length);
	}
	const keyOf = group === 'space' ? (x) => x.space ?? NO_SPACE : (x) => x.machine;
	const map = new Map();
	for (const x of list) {
		const key = keyOf(x);
		if (!map.has(key)) map.set(key, []);
		map.get(key).push(x);
	}
	const groups = [...map].map(([key, items]) => {
		const space = SPACES.find((s) => s.id === key);
		const machine = MACHINES.find((m) => m.name === key);
		const sub = group === 'space' ? (space ? space.folder : '') : machineNote(machine);
		return { key, title: key, sub, items, urgency: Math.min(...items.map(rank)), last: key === NO_SPACE };
	});
	return groups.sort((x, y) => Number(x.last) - Number(y.last) || x.urgency - y.urgency || x.title.localeCompare(y.title, 'en'));
}

/** A group's rows: sorted, pinned first, and a worker right under its parent when both are here. */
function rowsOf(items, sort, opts) {
	const sorted = [...items].sort(SORTERS[sort]).sort((x, y) => Number(Boolean(y.pinned)) - Number(Boolean(x.pinned)));
	const parentOf = (x) => (x.parent ? AGENTS.find((p) => p.machine === x.machine && p.addr.split('/').pop() === x.parent) : undefined);
	const here = new Set(sorted);
	const out = [];
	const place = (x, child) => {
		const parent = parentOf(x);
		out.push(row(x, { ...opts, child, parentName: parent && !child ? parent.name : undefined }));
		for (const c of sorted) if (parentOf(c) === x) place(c, true);
	};
	for (const x of sorted) if (!(parentOf(x) && here.has(parentOf(x)))) place(x, false);
	return out.join('');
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

export function agentsPage(stage) {
	const collapsed = new Set(['idle', 'off']);

	const draw = () => {
		const w = world();
		const all = AGENTS.filter((x) => w.machines.some((m) => m.name === x.machine));
		const list = all.filter(w.inView);
		// By machine only makes sense under All; with one machine in view the panel falls back to Needs me.
		const wanted = pick('preset', 'needs');
		const preset = PRESETS[wanted] && !(wanted === 'machine' && !w.multi) ? wanted : 'needs';
		const { group, sort } = PRESETS[preset];
		const rowOpts = { machine: w.multi && group !== 'machine' };

		const keys = Object.keys(PRESETS).filter((k) => k !== 'machine' || w.multi);
		const controls = `<div class="gj-seg" role="group" aria-label="Arrange by">${keys.map((k) => `<button data-preset="${k}" aria-pressed="${String(preset === k)}">${PRESETS[k].label}</button>`).join('')}</div>`;

		const groups = groupsOf(list, group)
			.map((g) => {
				const isCollapsed = collapsed.has(g.key);
				return (g.title === null ? '' : groupHead(g, isCollapsed, group !== 'state')) + (isCollapsed ? '' : rowsOf(g.items, sort, rowOpts));
			})
			.join('');

		stage.dataset.side = 'right';
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = pick('density', 'roomy');
		const listEl = stage.querySelector('.gj-panel-list');
		const scroll = listEl ? listEl.scrollTop : 0;
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Agents">' +
			`<header class="gj-panel-head"><h1 class="gj-panel-title">Agents</h1><span class="gj-panel-sum">${counts(list)}</span>` +
			// Quiet by choice should not look like "nothing needs me": the muted bell says why the phone is silent.
			(notifyOn() ? '' : `<span class="gj-quiet">${icon('bell-off', 'xs')}Notifications off</span>`) +
			'</header>' +
			machineChips(w, all) +
			controls +
			'<div class="gj-panel-list">' +
			`<div class="gj-cos">${row(COS)}<button class="gj-callbtn" aria-label="Call the Chief of Staff">${icon('phone', 's')}</button></div>` +
			(groups || '<div class="gj-empty">No agents here.</div>') +
			'</div>' +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-preset], [data-group]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.preset) setPick('preset', t.dataset.preset);
		else if (t.dataset.group) collapsed.has(t.dataset.group) ? collapsed.delete(t.dataset.group) : collapsed.add(t.dataset.group);
		draw();
	});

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
	const collapsed = new Set();
	const terminals = [...AGENTS, ...SHELLS];
	const kindLabel = (x) => AGENT_KINDS[x.agent]?.label ?? x.agent;
	const termRow = (x, indent) => row(x, { where: false, fallback: kindLabel(x) }).replace('class="gj-row"', `class="gj-row"${indent ? ' data-indent' : ''}`);

	const draw = () => {
		const w = world();
		const shown = w.machines.filter((m) => w.chosen === 'all' || m.name === w.chosen);
		const body = shown
			.map((m) => {
				const mine = terminals.filter((x) => x.machine === m.name);
				const mKey = `m:${m.name}`;
				const mHead = w.multi
					? `<button class="gj-group-head" data-level="machine" data-group="${mKey}" aria-expanded="${String(!collapsed.has(mKey))}">${icon('chevron-down', 's', 'gj-chev')}${icon(m.state === 'unreachable' ? 'wifi-off' : 'server', 's')}<span class="gj-group-name">${m.name}</span><span class="gj-group-sub">${machineNote(m)}</span>${counts(mine)}</button>`
					: '';
				if (w.multi && collapsed.has(mKey)) return mHead;
				const spaces = SPACES.filter((s) => s.machine === m.name)
					.map((s) => {
						const inSpace = mine.filter((x) => x.space === s.id);
						const key = `s:${s.id}`;
						const head =
							'<div class="gj-group-line">' +
							`<button class="gj-group-head" data-group="${key}" aria-expanded="${String(!collapsed.has(key))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">${esc(s.id)}</span><span class="gj-group-sub">${esc(s.folder)}</span>${counts(inSpace)}</button>` +
							`<button class="gj-iconbtn" aria-label="New agent in ${esc(s.id)}">${icon('plus', 's')}</button></div>`;
						if (collapsed.has(key)) return head;
						const tabs = s.tabs
							.map((tab, i) => {
								const inTab = inSpace.filter((x) => x.tab === tab);
								if (!inTab.length) return '';
								// A tab with one terminal is that terminal; only a split tab gets a heading.
								if (inTab.length === 1) return termRow(inTab[0], false);
								return `<div class="gj-subhead">${esc(tab || `tab ${i + 1}`)}</div>${inTab.map((x) => termRow(x, true)).join('')}`;
							})
							.join('');
						return head + tabs;
					})
					.join('');
				const loose = mine.filter((x) => !x.space);
				const looseKey = `u:${m.name}`;
				const looseHtml = loose.length
					? `<button class="gj-group-head" data-group="${looseKey}" aria-expanded="${String(!collapsed.has(looseKey))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">${NO_SPACE}</span><span class="gj-group-sub"></span>${counts(loose)}</button>` +
						(collapsed.has(looseKey) ? '' : loose.map((x) => row(x, { where: false, fallback: x.cwd })).join(''))
					: '';
				return mHead + spaces + looseHtml;
			})
			.join('');

		const on = notifyOn();
		stage.dataset.side = 'left';
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = 'tight';
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Workspace">' +
			'<header class="gj-panel-head"><h1 class="gj-panel-title">Workspace</h1></header>' +
			machineChips(w, AGENTS.filter((x) => w.machines.some((m) => m.name === x.machine))) +
			`<div class="gj-panel-list">${body}</div>` +
			// The foot: the one thing you come here to start, then the two things you set. The bell is a switch
			// for every notification at once; what is sent when it is on lives in Settings.
			`<footer class="gj-panel-foot"><button class="gj-cta">${icon('plus', 's')}New agent</button>` +
			`<button class="gj-iconbtn gj-bell" data-notify role="switch" aria-checked="${String(on)}" aria-label="Notifications">${icon(on ? 'bell' : 'bell-off')}</button>` +
			`<a class="gj-iconbtn" href="settings.html" aria-label="Settings">${icon('settings')}</a></footer>` +
			'</section>';
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-group], [data-notify]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.notify !== undefined) setPick('notify', notifyOn() ? 'off' : 'on');
		else collapsed.has(t.dataset.group) ? collapsed.delete(t.dataset.group) : collapsed.add(t.dataset.group);
		redraw?.();
		draw();
	});

	const redraw = galleryBar(
		'Workspace (left panel)',
		[
			{ name: 'machines', label: 'machines', options: [['3', 'three'], ['1', 'one']], value: () => pick('machines', '3') },
			{ name: 'notify', label: 'notifications', options: [['on', 'on'], ['off', 'off']], value: () => pick('notify', 'on') },
		],
		draw,
	);
	draw();
}
