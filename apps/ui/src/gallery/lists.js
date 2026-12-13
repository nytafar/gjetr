// The two panels: agents (right) and workspace (left). The agents panel offers three ways to sort and
// group, and all three really rearrange the fixture.
import { AGENTS, COS, MACHINES, SHELLS, SPACES } from './fixture.js';
import { icon, AGENT_KINDS } from './icons.js';
import { counts, esc, galleryBar, pick, row, setPick } from './lib.js';

const RANK = { blocked: 0, error: 1, done: 2, working: 3, idle: 4 };
const rank = (x) => (x.offline ? 5 : RANK[x.state]);
const SORTERS = {
	attention: (x, y) => rank(x) - rank(y) || x.min - y.min,
	recent: (x, y) => x.min - y.min,
	name: (x, y) => x.name.localeCompare(y.name, 'nb'),
};
const STATE_GROUPS = [
	['wait', 'Venter på deg', 'blocked'],
	['done', 'Ferdig', 'done'],
	['work', 'Jobber', 'working'],
	['idle', 'Ledig', ''],
	['off', 'Utilgjengelig', ''],
];
const stateKey = (x) => (x.offline ? 'off' : x.state === 'blocked' || x.state === 'error' ? 'wait' : x.state === 'done' ? 'done' : x.state === 'working' ? 'work' : 'idle');

const GROUP_LABEL = { none: 'Ingen', state: 'Tilstand', space: 'Rom', machine: 'Maskin', folder: 'Mappe' };
const SORT_LABEL = { attention: 'Oppmerksomhet', recent: 'Sist endret', name: 'Navn' };
const PRESETS = {
	needs: { label: 'Trenger meg', group: 'state', sort: 'attention' },
	space: { label: 'Rom', group: 'space', sort: 'attention' },
	machine: { label: 'Maskin', group: 'machine', sort: 'attention' },
	recent: { label: 'Nylig', group: 'none', sort: 'recent' },
};

/** The machines in play: `?machines=1` is the one-machine case, where chips and by-machine go away. */
function world() {
	const one = pick('machines', '3') === '1';
	const machines = one ? MACHINES.slice(0, 1) : MACHINES;
	const names = new Set(machines.map((m) => m.name));
	const chosen = one ? 'alle' : pick('machine', 'alle');
	const inView = (x) => names.has(x.machine) && (chosen === 'alle' || x.machine === chosen);
	return { one, machines, chosen, inView, multi: !one && chosen === 'alle' };
}

function machineChips(w, agents) {
	if (w.one) return '';
	const chip = (value, label, list, offline) =>
		`<button class="gj-chip" data-machine="${value}" aria-pressed="${String(w.chosen === value)}"${offline ? ' data-offline' : ''}>${offline ? icon('wifi-off', 'xs') : ''}${esc(label)}${counts(list)}</button>`;
	return (
		'<div class="gj-chips">' +
		chip('alle', 'Alle', agents) +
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
	const keyOf = group === 'space' ? (x) => x.space ?? 'Utenfor rom' : group === 'machine' ? (x) => x.machine : (x) => x.cwd;
	const map = new Map();
	for (const x of list) {
		const key = keyOf(x);
		if (!map.has(key)) map.set(key, []);
		map.get(key).push(x);
	}
	const groups = [...map].map(([key, items]) => {
		const space = SPACES.find((s) => s.id === key);
		const machine = MACHINES.find((m) => m.name === key);
		const sub = group === 'space' ? (space ? space.folder : '') : group === 'machine' ? (machine.state === 'local' ? 'denne maskinen' : machine.state === 'unreachable' ? `utilgjengelig · ${machine.why}` : 'tilkoblet') : '';
		return { key, title: key, sub, items, urgency: Math.min(...items.map(rank)), last: key === 'Utenfor rom' };
	});
	return groups.sort((x, y) => Number(x.last) - Number(y.last) || x.urgency - y.urgency || x.title.localeCompare(y.title, 'nb'));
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

export function agentsPage(stage) {
	const collapsed = new Set(['idle', 'off']);
	let sheet = null;
	const v = () => pick('v', 'A');

	/** What the three approaches boil down to: a grouping, a sort, and (C) a sub-grouping. */
	const arrangement = (w) => {
		const allow = (g) => (g === 'machine' && !w.multi ? 'state' : g);
		if (v() === 'A') {
			const preset = PRESETS[pick('preset', 'needs')] && !(pick('preset', 'needs') === 'machine' && !w.multi) ? pick('preset', 'needs') : 'needs';
			return { preset, group: PRESETS[preset].group, sort: PRESETS[preset].sort, sub: 'none' };
		}
		if (v() === 'B') return { group: allow(pick('group', 'space')), sort: pick('sort', 'attention'), sub: 'none' };
		const sub = pick('sub', 'none');
		return { group: 'state', sort: 'recent', sub: sub === 'machine' && !w.multi ? 'none' : sub };
	};

	const draw = () => {
		const w = world();
		const all = AGENTS.filter((x) => w.machines.some((m) => m.name === x.machine));
		const list = all.filter(w.inView);
		const arr = arrangement(w);
		const rowOpts = { machine: w.multi && arr.group !== 'machine' && arr.sub !== 'machine' };

		let controls = '';
		if (v() === 'A') {
			const keys = Object.keys(PRESETS).filter((k) => k !== 'machine' || w.multi);
			controls = `<div class="gj-seg">${keys.map((k) => `<button data-preset="${k}" aria-pressed="${String(arr.preset === k)}">${PRESETS[k].label}</button>`).join('')}</div>`;
		} else if (v() === 'B') {
			controls =
				'<div class="gj-picks">' +
				`<button class="gj-pick" data-sheet="group" aria-label="Gruppér etter">${icon('layers', 's')}<span>${GROUP_LABEL[arr.group]}</span>${icon('chevron-down', 'xs')}</button>` +
				`<button class="gj-pick" data-sheet="sort" aria-label="Sortér etter">${icon('arrow-up-down', 's')}<span>${SORT_LABEL[arr.sort]}</span>${icon('chevron-down', 'xs')}</button>` +
				'</div>';
		}
		const subPick = v() === 'C' ? `<button class="gj-pick" data-small data-sheet="sub">${icon('layers', 'xs')}<span>${arr.sub === 'none' ? 'Del opp' : GROUP_LABEL[arr.sub]}</span>${icon('chevron-down', 'xs')}</button>` : '';

		const groups = groupsOf(list, arr.group)
			.map((g) => {
				const isCollapsed = collapsed.has(g.key);
				let body = '';
				if (!isCollapsed) {
					if (arr.sub !== 'none') {
						body = groupsOf(g.items, arr.sub)
							.map((s) => `<div class="gj-subhead">${esc(s.title)}</div>${rowsOf(s.items, arr.sort, rowOpts)}`)
							.join('');
					} else body = rowsOf(g.items, arr.sort, rowOpts);
				}
				return (g.title === null ? '' : groupHead(g, isCollapsed, arr.group !== 'state')) + body;
			})
			.join('');

		let sheetHtml = '';
		if (sheet) {
			const options =
				sheet === 'group'
					? Object.keys(GROUP_LABEL).filter((k) => k !== 'machine' || w.multi).map((k) => [k, GROUP_LABEL[k], arr.group === k])
					: sheet === 'sort'
						? Object.keys(SORT_LABEL).map((k) => [k, SORT_LABEL[k], arr.sort === k])
						: [['none', 'Ikke del opp'], ['space', 'Rom'], ['machine', 'Maskin']].filter(([k]) => k !== 'machine' || w.multi).map(([k, t]) => [k, t, arr.sub === k]);
			sheetHtml =
				'<div class="gj-sheet-scrim" data-close-sheet></div><div class="gj-sheet" role="menu">' +
				`<div class="gj-sheet-title">${sheet === 'group' ? 'Gruppér etter' : sheet === 'sort' ? 'Sortér etter' : 'Del opp hver tilstand etter'}</div>` +
				options.map(([k, t, on]) => `<button class="gj-sheet-item" role="menuitemradio" aria-checked="${String(on)}" data-set="${sheet}" data-value="${k}"><span>${t}</span>${icon('check', 's')}</button>`).join('') +
				'</div>';
		}

		stage.dataset.side = 'right';
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = pick('density', 'roomy');
		const listEl = stage.querySelector('.gj-panel-list');
		const scroll = listEl ? listEl.scrollTop : 0;
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Agenter">' +
			`<header class="gj-panel-head"><h1 class="gj-panel-title">Agenter</h1><span class="gj-panel-sum">${counts(list)}</span>${subPick}</header>` +
			machineChips(w, all) +
			controls +
			'<div class="gj-panel-list">' +
			`<div class="gj-cos">${row(COS)}<button class="gj-callbtn" aria-label="Ring stabssjefen">${icon('phone', 's')}</button></div>` +
			(groups || '<div class="gj-empty">Ingen agenter her.</div>') +
			'</div>' +
			sheetHtml +
			'</section>';
		stage.querySelector('.gj-panel-list').scrollTop = scroll;
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-preset], [data-sheet], [data-set], [data-close-sheet], [data-group]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else if (t.dataset.preset) setPick('preset', t.dataset.preset);
		else if (t.dataset.sheet) sheet = t.dataset.sheet;
		else if (t.dataset.set) {
			setPick(t.dataset.set, t.dataset.value);
			sheet = null;
		} else if (t.dataset.closeSheet !== undefined) sheet = null;
		else if (t.dataset.group) collapsed.has(t.dataset.group) ? collapsed.delete(t.dataset.group) : collapsed.add(t.dataset.group);
		draw();
	});

	galleryBar(
		'Agenter (høyre panel)',
		[
			{ name: 'v', label: 'sortering', options: [['A', 'A · forvalg'], ['B', 'B · gruppér + sortér'], ['C', 'C · alltid tilstand']], value: v },
			{ name: 'machines', label: 'maskiner', options: [['3', 'tre'], ['1', 'én']], value: () => pick('machines', '3') },
		],
		draw,
	);
	if (pick('sheet', '')) sheet = pick('sheet', '');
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
		const shown = w.machines.filter((m) => w.chosen === 'alle' || m.name === w.chosen);
		const body = shown
			.map((m) => {
				const mine = terminals.filter((x) => x.machine === m.name);
				const mKey = `m:${m.name}`;
				const mHead = w.multi
					? `<button class="gj-group-head" data-level="machine" data-group="${mKey}" aria-expanded="${String(!collapsed.has(mKey))}">${icon('chevron-down', 's', 'gj-chev')}${icon(m.state === 'unreachable' ? 'wifi-off' : 'server', 's')}<span class="gj-group-name">${m.name}</span><span class="gj-group-sub">${m.state === 'local' ? 'denne maskinen' : m.state === 'unreachable' ? `utilgjengelig · ${m.why}` : 'tilkoblet'}</span>${counts(mine)}</button>`
					: '';
				if (w.multi && collapsed.has(mKey)) return mHead;
				const spaces = SPACES.filter((s) => s.machine === m.name)
					.map((s) => {
						const inSpace = mine.filter((x) => x.space === s.id);
						const key = `s:${s.id}`;
						const head =
							'<div class="gj-group-line">' +
							`<button class="gj-group-head" data-group="${key}" aria-expanded="${String(!collapsed.has(key))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">${esc(s.id)}</span><span class="gj-group-sub">${esc(s.folder)}</span>${counts(inSpace)}</button>` +
							`<button class="gj-iconbtn" aria-label="Ny agent i ${esc(s.id)}">${icon('plus', 's')}</button></div>`;
						if (collapsed.has(key)) return head;
						const tabs = s.tabs
							.map((tab, i) => {
								const inTab = inSpace.filter((x) => x.tab === tab);
								if (!inTab.length) return '';
								// A tab with one terminal is that terminal; only a split tab gets a heading.
								if (inTab.length === 1) return termRow(inTab[0], false);
								return `<div class="gj-subhead">${esc(tab || `fane ${i + 1}`)}</div>${inTab.map((x) => termRow(x, true)).join('')}`;
							})
							.join('');
						return head + tabs;
					})
					.join('');
				const loose = mine.filter((x) => !x.space);
				const looseKey = `u:${m.name}`;
				const looseHtml = loose.length
					? `<button class="gj-group-head" data-group="${looseKey}" aria-expanded="${String(!collapsed.has(looseKey))}">${icon('chevron-down', 's', 'gj-chev')}<span class="gj-group-name">Utenfor rom</span><span class="gj-group-sub"></span>${counts(loose)}</button>` +
						(collapsed.has(looseKey) ? '' : loose.map((x) => row(x, { where: false, fallback: x.cwd })).join(''))
					: '';
				return mHead + spaces + looseHtml;
			})
			.join('');

		stage.dataset.side = 'left';
		stage.dataset.ind = pick('ind', 'ring');
		stage.dataset.density = 'tight';
		stage.innerHTML =
			'<section class="gj-panel" aria-label="Arbeidsområde">' +
			'<header class="gj-panel-head"><h1 class="gj-panel-title">Arbeidsområde</h1></header>' +
			machineChips(w, AGENTS.filter((x) => w.machines.some((m) => m.name === x.machine))) +
			`<div class="gj-panel-list">${body}</div>` +
			`<footer class="gj-panel-foot"><button class="gj-cta">${icon('plus', 's')}Ny agent</button><button class="gj-iconbtn" aria-label="Innstillinger">${icon('settings')}</button></footer>` +
			'</section>';
	};

	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-machine], [data-group]');
		if (!t) return;
		if (t.dataset.machine) setPick('machine', t.dataset.machine);
		else collapsed.has(t.dataset.group) ? collapsed.delete(t.dataset.group) : collapsed.add(t.dataset.group);
		draw();
	});

	galleryBar('Arbeidsområde (venstre panel)', [{ name: 'machines', label: 'maskiner', options: [['3', 'tre'], ['1', 'én']], value: () => pick('machines', '3') }], draw);
	draw();
}
