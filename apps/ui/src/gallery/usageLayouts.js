// Usage (design 10), the layouts: how a surface with room (the open dock at the foot of a side panel, the
// home-screen widget) arranges accounts and their windows. One list. A layout is an organising principle, the
// same on every surface, and draws only from the view (usageKit's usageView), so a new one is an entry here
// and a block in ui.css ("Usage layouts"). The surface around it carries the choices as attributes, and the
// sheet turns them into sizes: data-udensity (roomy, tight) picks a block of custom properties, data-detail
// (1 sparse, 2 with resets, 3 full) hides what is marked for a fuller detail (data-d), data-meter says how a
// window is drawn (bar, pips, ring): every layout draws every meter.
import { icon } from './icons.js';
import { hot, mark, meter } from './usageKit.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The pieces every layout uses ----------------------------------------------------------------------------

/** A window's figure, coloured only from 75 %. */
const num = (w, cls = 'gj-u-num') => `<b class="${cls}" data-level="${w.level}">${w.num}${w.percent === null ? '' : '<small>%</small>'}</b>`;

/** When a window resets, as a clock time, long (Fri 09:00) and short (Fri): the sheet shows the one that fits. A hot window's reset is an essential. */
function reset(w, detail = hot(w.level) ? 1 : 2) {
	if (w.rolled) return `<small class="gj-u-reset" data-d="${detail}">reset ${w.rolled}</small>`;
	if (!w.reset) return '';
	return `<small class="gj-u-reset" data-d="${detail}">↻ <span data-long>${w.reset}</span><span data-short>${w.resetShort}</span></small>`;
}

/** Running agents: a count, in the text's own colour (colour is for levels). */
const run = (a) => (a.running ? `<span class="gj-u-run" aria-label="${a.running} running">${icon('play', 'xs')}<b>${a.running}</b><i> running</i></span>` : '');

/** Who: the provider's mark, the label, then the plan (detail 3) and the running count. */
const who = (a) =>
	`<div class="gj-u-who">${mark(a)}<b>${esc(a.label)}</b><span class="gj-u-sub">${a.plan ? `<small data-d="3">${esc(a.plan)}</small>` : ''}${run(a)}</span></div>`;

/** A window as a few words: a model's own window, or the windows a layout has no meter for. */
const chip = (w, withReset = true) =>
	`<span class="gj-u-chip" data-win data-level="${w.level}"${w.stale ? ' data-stale' : ''} data-d="${w.scoped && !hot(w.level) ? 2 : 1}"><em>${w.code}</em>${num(w)}${withReset ? reset(w) : ''}</span>`;

/** What is said in words: the state first, then pace and credits. `skip`: kinds this layout draws itself. */
const notes = (a, skip = []) =>
	a.notes
		.filter((n) => !skip.includes(n.kind))
		.map((n) => `<span class="gj-u-note" data-kind="${n.kind}" data-level="${n.level}" data-d="${n.detail}"${n.only ? ` data-only="${n.only}"` : ''}>${esc(n.text)}</span>`)
		.join('');

const extra = (inner) => (inner ? `<div class="gj-u-extra">${inner}</div>` : '<div class="gj-u-extra"></div>');
const acc = (a, cls, inner) => `<section class="${cls}" data-acc data-level="${a.level}" data-state="${a.state}">${inner}</section>`;
const win = (w) => `data-win data-level="${w.level}"${w.stale ? ' data-stale' : ''}`;

// The layouts ---------------------------------------------------------------------------------------------

/** Table: accounts down, windows across. Compare the same window between accounts. */
function table(view, { meter: m }) {
	const codes = view.accounts[0]?.main.map((w) => w.code) ?? [];
	// A ring carries its own figure, so the cell is the ring with the reset beside it.
	const cell = (w) => `<div class="gj-u-cell" ${win(w)}>${m === 'ring' ? '' : num(w)}${reset(w, 2)}${meter(w, m)}</div>`;
	// The windows' names stand once, over the first account. Every row carries them and the sheet shows the first
	// row's, so they stay with whichever account is first.
	const head = `<div class="gj-ut-head"><span></span>${codes.map((c) => `<em>${c}</em>`).join('')}</div>`;
	const row = (a) => acc(a, 'gj-ut-row', head + who(a) + a.main.map(cell).join('') + extra(a.scoped.map((w) => chip(w)).join('') + notes(a, ['reset-scoped'])));
	return view.accounts.map(row).join('');
}

/** Bands: one band per account, its windows stacked the full width. Read one account at a time. A ring here is a small dial before the figure. */
function bands(view, { meter: m }) {
	const line = (w) => `<div class="gj-ub-win" ${win(w)}${w.scoped && !hot(w.level) ? ' data-d="2"' : ''}><em>${w.code}</em>${meter(w, m)}${num(w)}${reset(w, 2)}</div>`;
	return view.accounts.map((a) => acc(a, 'gj-ub-acc', who(a) + a.windows.map(line).join('') + extra(notes(a)))).join('');
}

/** Lead: the tightest first, each account's one number large. What is near its limit reads first. */
function lead(view, { meter: m }) {
	const rank = (a) => (a.state === 'blocked' ? 1000 : 0) + (a.state === 'relogin' ? -1 : (a.tight.percent ?? -1));
	const one = (a) => {
		const t = a.tight;
		const rest = a.windows.filter((w) => w.code !== t.code);
		return acc(
			a,
			'gj-ul-acc',
			who(a) +
				// With rings the large figure is the ring itself, and there is no bar under it.
				`<div class="gj-ul-n" ${win(t)}>${m === 'ring' ? meter(t, 'ring') : num(t, 'gj-u-big')}</div>` +
				`<div class="gj-ul-of" ${win(t)}><em>${t.code}</em>${reset(t)}</div>` +
				(m === 'ring' ? '' : `<div class="gj-ul-bar" ${win(t)}>${meter(t, m)}</div>`) +
				extra(rest.map((w) => chip(w)).join('') + notes(a, ['reset', 'reset-scoped'])),
		);
	};
	return [...view.accounts].sort((x, y) => rank(y) - rank(x)).map(one).join('');
}

/** Columns: accounts across, windows down. Uses height; best with three accounts. With rings the figure is inside the ring. */
function columns(view, { meter: m }) {
	const cell = (w) => `<div class="gj-uc-win" ${win(w)}><em>${w.code}</em>${reset(w)}${m === 'ring' ? meter(w, 'ring') : num(w) + meter(w, m)}</div>`;
	return view.accounts.map((a) => acc(a, 'gj-uc-acc', who(a) + a.main.map(cell).join('') + extra(a.scoped.map((w) => chip(w, hot(w.level))).join('') + notes(a, ['reset', 'reset-scoped'])))).join('');
}

/**
 * `surfaces`: where it is offered. `why`: the reason to pick it.
 * `build`: how Glance (RemoteViews: rows, columns, boxes, text, images) draws it as a widget.
 */
export const LAYOUTS = [
	{
		id: 'table', name: 'Table', draw: table, surfaces: ['dock', 'widget'],
		why: 'Accounts down, 5h and 7d across. The same window lines up between accounts, so the eye compares 5h with 5h.',
		build: 'A Column of Rows: the name in a fixed width, each window with defaultWeight. The line under a row (a model’s window, notes) is a Row of Texts cut at one line. No bitmap.',
	},
	{
		id: 'bands', name: 'Bands', draw: bands, surfaces: ['dock', 'widget'],
		why: 'A band per account, its windows stacked the full width: the longest bars, a line per window with its whole reset, and a model’s own window is one more line.',
		build: 'A Column per account, a Row per window: code, meter, number and reset in fixed widths, so a bar’s width is known. No bitmap.',
	},
	{
		id: 'lead', name: 'Lead', draw: lead, surfaces: ['dock', 'widget'],
		why: 'Tightest first, one large number per account. Answers “what is near its limit” before anything else; the other windows are words under it.',
		build: 'Text and one meter per account; the order comes from the view. The other windows are a Row of Texts on one line, cut where it ends, so the view puts what is near its limit first. No bitmap.',
	},
	{
		id: 'columns', name: 'Columns', draw: columns, surfaces: ['dock', 'widget'],
		why: 'Accounts across, windows down: three accounts side by side with large numbers. Uses the height of 3 or 4 launcher rows; a fourth account starts a second row.',
		build: 'A Row of Columns with defaultWeight. No bitmap.',
	},
];

/** What Glance cannot do that the drawings here do, and what each becomes. Checked against the Glance reference. */
export const GLANCE_LIMITS = [
	'Text is one string in one style, and a Row lines up by top, centre or bottom, not by baseline: a figure with its small % is two Texts aligned to the bottom (the % a dp or two off the baseline), or one Text with the % at full size.',
	'Nothing wraps: a line of notes is a Row of Texts with maxLines 1, so the view orders them by what matters and the last is cut.',
	'No opacity on a view: the old picture and a window that has rolled are a second set of colours (the faint ink), not a dimmed widget.',
	'The hatched bar of an unknown window is a drawable; a plain track with – beside it says the same without one.',
	'Row and Column weights are equal shares only (defaultWeight), so unequal columns have fixed dp widths.',
];

export const layoutsFor = (surface) => LAYOUTS.filter((l) => l.surfaces.includes(surface));
const layoutOf = (id, surface) => layoutsFor(surface).find((l) => l.id === id) ?? layoutsFor(surface)[0];

/** How each meter is built in Glance, for the notes beside a widget. */
export const METER_BUILD = {
	bar: 'Bar: two Boxes, the fill’s width in dp worked out from the widget’s size (SizeMode.Exact, LocalSize); the pace tick is a third Box 2 dp wide. Rounded ends need Android 12. LinearProgressIndicator is the fallback: square, and no tick.',
	pips: 'Segments: ten Boxes with defaultWeight, lit up to the percent, and a mark under the segment even use has reached. No size to work out, no bitmap.',
	ring: 'Ring: a classic ProgressBar with a ring drawable that fills by level (shape ring, useLevel), brought in through AndroidRemoteViews, its colour set from code on Android 12 and up; Glance’s own circular indicator only spins. The pace tick is a vector drawable in steps (one per 5 %) laid over it, the number a Text on top. No bitmap. To try on a device first.',
};

// The surfaces --------------------------------------------------------------------------------------------

// Detail as a choice: sparse (1) or full (3). Auto takes it from the surface and its density; 2 (with resets) is
// a step only auto lands on, when a widget has room for the reset times and not for the rest.
const CHOSEN = { sparse: 1, full: 3 };
const DETAIL = { dock: { roomy: 3, tight: 1 }, widget: { roomy: 3, tight: 3 } };

function attrs(surface, l, view, { density, detail, meter: m }) {
	const d = CHOSEN[detail] ?? DETAIL[surface][density];
	return `data-surface="${surface}" data-layout="${l.id}" data-udensity="${density}" data-detail="${d}"${CHOSEN[detail] ? '' : ' data-detail-auto'} data-meter="${m}"${view.old ? ' data-old' : ''}`;
}

const body = (l, view, m) =>
	`<div class="gj-u-body" data-layout="${l.id}"${view.accounts.length > 3 ? ' data-wrap' : ''} style="--n:${Math.min(view.accounts.length, 3)}">${l.draw(view, { meter: m })}</div>`;
const readAt = (view) => (view.old ? `<small data-old>${icon('wifi-off', 'xs')}read ${view.read} · ${view.link}</small>` : `<small>read ${view.read}</small>`);

/**
 * The open dock at the foot of a side panel. `density`: roomy or tight. `detail`: auto (full when roomy,
 * sparse when tight), sparse or full. `meter`: bar, pips or ring.
 */
export function usageDockOpen(layout, view, { density = 'roomy', detail = 'auto', meter: m = 'bar' } = {}) {
	const l = layoutOf(layout, 'dock');
	const head = `<header class="gj-dock-head"><a class="gj-dock-title" href="usage.html">${icon('gauge', 's')}Usage</a>${readAt(view)}<button class="gj-iconbtn" aria-label="Fold">${icon('chevron-down', 'xs')}</button></header>`;
	return `<div class="gj-u" ${attrs('dock', l, view, { density, detail, meter: m })}>${head}${body(l, view, m)}</div>`;
}

/**
 * The home-screen widget, `cols` × `rows` launcher cells: a box of that size and no more. With detail auto it
 * shows as much as fits (fitWidgets below).
 */
export function usageWidget(layout, view, { density = 'roomy', detail = 'auto', meter: m = 'bar', cols = 4, rows = 3 } = {}) {
	const l = layoutOf(layout, 'widget');
	const head = `<header class="gj-u-head">${icon('gauge', 'xs')}<b>Usage</b><small class="gj-u-cut" hidden></small>${readAt(view)}</header>`;
	return `<div class="gj-u" ${attrs('widget', l, view, { density, detail, meter: m })} data-rows="${rows}" style="--cols:${cols};--rows:${rows}" data-total="${view.accounts.length}">${head}${body(l, view, m)}</div>`;
}

/**
 * A widget cannot scroll and Glance cannot measure, so what a size holds has to be known beforehand. Here the
 * browser measures it, giving up the least important first:
 *   1. the small print (when detail is auto): everything, then with resets;
 *   2. room: a roomy widget whose reset times do not fit is drawn tight, and gets its small print back if
 *      that fits;
 *   3. the reset times: the essentials, roomy if that fits;
 *   4. accounts: one at a time, the calm ones first (nothing at 75 % or more, no state to fix), from the end;
 *      the head then says "3 of 5", and the steps above are tried again for those that are left.
 * Returns what each widget ended with, which is the table the app needs (layout, size, density and the number
 * of accounts → detail, density and accounts shown). A widget whose one account does not fit is an error.
 */
export function fitWidgets(root) {
	return [...root.querySelectorAll('.gj-u[data-surface="widget"]')].map((el) => {
		const box = el.querySelector('.gj-u-body');
		const over = () => box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1;
		const auto = el.dataset.detailAuto !== undefined;
		const chosen = { density: el.dataset.udensity, detail: el.dataset.detail };
		const roomy = chosen.density === 'roomy';
		/**
		 * What to try, in order. A widget keeps its room as long as the reset times fit; when they do not it
		 * is drawn tight before it loses them, and essentials are the last resort. A chosen detail is kept.
		 */
		const tries = auto
			? [['roomy', 3], ['roomy', 2], ['tight', 3], ['tight', 2], ['roomy', 1], ['tight', 1]].filter(([d]) => roomy || d === 'tight')
			: [[chosen.density, chosen.detail], ...(roomy ? [['tight', chosen.detail]] : [])];
		const settle = () => {
			for (const [density, detail] of tries) {
				el.dataset.udensity = density;
				el.dataset.detail = String(detail);
				if (!over()) return true;
			}
			return false;
		};
		const total = box.querySelectorAll('[data-acc]').length;
		let fits = settle();
		while (!fits) {
			const left = [...box.querySelectorAll('[data-acc]')];
			if (left.length < 2) break;
			const calm = left.filter((a) => a.dataset.state === 'ok' && !hot(a.dataset.level));
			(calm.length ? calm : left).at(-1).remove();
			box.style.setProperty('--n', String(Math.min(left.length - 1, 3)));
			if (left.length - 1 <= 3) delete box.dataset.wrap;
			fits = settle();
		}
		const shown = box.querySelectorAll('[data-acc]').length;
		if (shown < total) {
			const cut = el.querySelector('.gj-u-cut');
			cut.hidden = false;
			cut.textContent = `${shown} of ${total}`;
		}
		if (!fits) console.error(`usage widget ${el.dataset.layout} ${el.dataset.rows} rows ${el.dataset.udensity}: does not fit (${box.scrollWidth}×${box.scrollHeight} in ${box.clientWidth}×${box.clientHeight})`);
		return { el, layout: el.dataset.layout, detail: Number(el.dataset.detail), shown, of: total, tightened: el.dataset.udensity !== chosen.density, fits };
	});
}
