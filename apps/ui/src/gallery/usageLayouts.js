// Usage (design 10), the layouts: how a surface with room (the open dock at the foot of a side panel, the
// home-screen widget) arranges accounts and their windows. One list. A layout is an organising principle, the
// same on every surface, and draws only from the view (the app's UsageView: usageKit), so a new one is an entry here
// and a block in ui.css ("Usage layouts"). The surface around it carries the choices as attributes, and the
// sheet turns them into sizes: data-udensity (roomy, tight) picks a block of custom properties, data-detail
// (1 sparse, 2 with resets, 3 full) hides what is marked for a fuller detail (data-d), data-meter says how a
// window is drawn (bar, pips, ring): every layout draws every meter.
import { icon } from './icons.js';
import { accountsOf, dockHead, faded, hasUsage, hot, mainOf, mark, meter, num as numText, rank, readText, scopedOf, usageDock } from './usageKit.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// The pieces every layout uses ----------------------------------------------------------------------------

/** A window's figure, coloured only from 75 %. */
const num = (w, cls = 'gj-u-num') => `<b class="${cls}" data-level="${w.level}">${numText(w)}${w.percent === null ? '' : '<small>%</small>'}</b>`;

/** When a window resets, as a clock time, long (Fri 09:00) and short (Fri): the sheet shows the one that fits. A hot window's reset is an essential. */
function reset(w, detail = hot(w.level) ? 1 : 2) {
	if (w.rolled) return `<small class="gj-u-reset" data-d="${detail}">reset ${w.rolled}</small>`;
	if (!w.reset) return '';
	return `<small class="gj-u-reset" data-d="${detail}">↻ <span data-long>${esc(w.reset)}</span><span data-short>${esc(w.resetShort ?? w.reset)}</span></small>`;
}

/** Running agents: a count, in the text's own colour (colour is for levels). */
const run = (a) => (a.running ? `<span class="gj-u-run" aria-label="${a.running} running">${icon('play', 'xs')}<b>${a.running}</b><i> running</i></span>` : '');

/** Who: the provider's mark, the label, then the plan (detail 3) and the running count. */
const who = (a) =>
	`<div class="gj-u-who">${mark(a)}<b>${esc(a.label)}</b><span class="gj-u-sub">${a.plan ? `<small data-d="3">${esc(a.plan)}</small>` : ''}${run(a)}</span></div>`;

/** A window as a few words: a model's own window, or the windows a layout has no meter for. */
const chip = (w, withReset = true) =>
	`<span class="gj-u-chip" data-win data-level="${w.level}"${w.stale ? ' data-stale' : ''} data-d="${w.scoped && !hot(w.level) ? 2 : 1}"><em>${esc(w.code)}</em>${num(w)}${withReset ? reset(w) : ''}</span>`;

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

/** The account's own windows, which side by side and columns draw across or down: 5h and 7d, in that order. */
const MAIN = ['5h', '7d'];

/** Side by side: accounts down, windows across. Compare the same window between accounts. */
function side(view, { meter: m }) {
	// A ring carries its own figure, so the cell is the ring with the reset beside it. An account without one of
	// the windows has an empty cell there, so the same window stays in the same column.
	const cell = (w) => (w ? `<div class="gj-u-cell" ${win(w)}>${m === 'ring' ? '' : num(w)}${reset(w, 2)}${meter(w, m)}</div>` : '<div class="gj-u-cell"></div>');
	// The windows' names stand once, over the first account. Every row carries them and the sheet shows the first
	// row's, so they stay with whichever account is first.
	const head = `<div class="gj-ut-head"><span></span>${MAIN.map((c) => `<em>${c}</em>`).join('')}</div>`;
	const row = (a) => acc(a, 'gj-ut-row', head + who(a) + MAIN.map((id) => cell(mainOf(a).find((w) => w.id === id))).join('') + extra(scopedOf(a).map((w) => chip(w)).join('') + notes(a, ['reset-scoped'])));
	return view.accounts.map(row).join('');
}

/** Stacked: one band per account, its windows stacked the full width. Read one account at a time. A ring here is a small dial before the figure. */
function stacked(view, { meter: m }) {
	const line = (w) => `<div class="gj-ub-win" ${win(w)}${w.scoped && !hot(w.level) ? ' data-d="2"' : ''}><em>${esc(w.code)}</em>${meter(w, m)}${num(w)}${reset(w, 2)}</div>`;
	return view.accounts.map((a) => acc(a, 'gj-ub-acc', who(a) + a.windows.map(line).join('') + extra(notes(a)))).join('');
}

/** Tightest first: each account's one number large. What is near its limit reads first. */
function tightest(view, { meter: m }) {
	const one = (a) => {
		const t = a.tight;
		if (!t) return acc(a, 'gj-ul-acc', who(a) + extra(notes(a)));
		const rest = a.windows.filter((w) => w.id !== t.id);
		return acc(
			a,
			'gj-ul-acc',
			who(a) +
				// With rings the large figure is the ring itself, and there is no bar under it.
				`<div class="gj-ul-n" ${win(t)}>${m === 'ring' ? meter(t, 'ring') : num(t, 'gj-u-big')}</div>` +
				`<div class="gj-ul-of" ${win(t)}><em>${esc(t.code)}</em>${reset(t)}</div>` +
				(m === 'ring' ? '' : `<div class="gj-ul-bar" ${win(t)}>${meter(t, m)}</div>`) +
				extra(rest.map((w) => chip(w)).join('') + notes(a, ['reset', 'reset-scoped'])),
		);
	};
	return [...view.accounts].sort((x, y) => rank(y) - rank(x)).map(one).join('');
}

/** Columns: accounts across, windows down. Uses height; best with three accounts. With rings the figure is inside the ring. */
function columns(view, { meter: m }) {
	const cell = (w) => `<div class="gj-uc-win" ${win(w)}><em>${esc(w.code)}</em>${reset(w)}${m === 'ring' ? meter(w, 'ring') : num(w) + meter(w, m)}</div>`;
	return view.accounts.map((a) => acc(a, 'gj-uc-acc', who(a) + mainOf(a).map(cell).join('') + extra(scopedOf(a).map((w) => chip(w, hot(w.level))).join('') + notes(a, ['reset', 'reset-scoped'])))).join('');
}

/** Minimal: each account's tightest window and nothing else, tightest first. What a widget one row high or two columns wide. */
function minimal(view, { meter: m }) {
	const one = (a) => {
		const t = a.tight;
		const head = `<span class="gj-us-who">${mark(a)}<b>${esc(a.label)}</b></span>`;
		if (!t) return acc(a, 'gj-us-acc', `${head}<em>–</em>`);
		return acc(a, 'gj-us-acc', `${head}<em ${win(t)}>${esc(t.code)}</em>${m === 'ring' ? '' : num(t)}${meter(t, m)}`);
	};
	return [...view.accounts].sort((x, y) => rank(y) - rank(x)).map(one).join('');
}

/**
 * `surfaces`: where it is offered. `min`: the least widget, in cells, it can be drawn in. `why`: the reason to pick it.
 * `build`: how Glance (RemoteViews: rows, columns, boxes, text, images) draws it as a widget.
 */
export const LAYOUTS = [
	{
		id: 'side', name: 'Side by side', draw: side, surfaces: ['dock', 'widget'], min: [4, 2],
		why: 'Accounts down, 5h and 7d across. The same window lines up between accounts, so the eye compares 5h with 5h.',
		build: 'A Column of Rows: the name in a fixed width, each window with defaultWeight. The line under a row (a model’s window, notes) is a Row of Texts cut at one line. No bitmap.',
	},
	{
		id: 'stacked', name: 'Stacked', draw: stacked, surfaces: ['dock', 'widget'], min: [4, 2],
		why: 'A band per account, its windows stacked the full width: the longest bars, a line per window with its whole reset, and a model’s own window is one more line.',
		build: 'A Column per account, a Row per window: code, meter, number and reset in fixed widths, so a bar’s width is known. No bitmap.',
	},
	{
		id: 'tightest', name: 'Tightest first', draw: tightest, surfaces: ['dock', 'widget'], min: [2, 2],
		why: 'Tightest first, one large number per account. Answers “what is near its limit” before anything else; the other windows are words under it.',
		build: 'Text and one meter per account; the order comes from the view. The other windows are a Row of Texts on one line, cut where it ends, so the view puts what is near its limit first. No bitmap.',
	},
	{
		id: 'columns', name: 'Columns', draw: columns, surfaces: ['dock', 'widget'], min: [4, 3],
		why: 'Accounts across, windows down: three accounts side by side with large numbers. Uses the height of 3 or 4 launcher rows; a fourth account starts a second row.',
		build: 'A Row of Columns with defaultWeight. No bitmap.',
	},
	{
		id: 'minimal', name: 'Minimal', draw: minimal, surfaces: ['widget'], min: [2, 1],
		why: 'Each account’s tightest window and nothing else, tightest first. What a widget one row high has room for.',
		build: 'A Row (or, two columns wide, a Column) of accounts: mark, label, window, number and the meter. No bitmap.',
	},
];

/**
 * The widget's sizes in launcher cells, and the layout each gets when the widget's layout is left on auto: the
 * first rule that matches. The user resizes the widget and it steps through these; the app declares the same
 * steps in dp (SizeMode.Responsive), so the launcher picks the best fit and no size is worked out at runtime.
 */
export const WIDGET_SIZES = [[2, 1], [4, 1], [2, 2], [4, 2], [4, 3], [4, 4]];
export const WIDGET_AUTO = [
	{ when: (cols, rows) => rows === 1 || cols <= 2, layout: 'minimal', why: 'one row or two columns: the tightest window of each account' },
	{ when: (cols, rows) => rows >= 4, layout: 'stacked', why: 'tall: a band per account, every window with its whole reset' },
	{ when: () => true, layout: 'side', why: 'accounts down, 5h and 7d across' },
];
export const widgetAuto = (cols, rows) => WIDGET_AUTO.find((r) => r.when(cols, rows));
/** Whether a layout can be drawn in a widget of this size. */
export const widgetHolds = (l, cols, rows) => cols >= l.min[0] && rows >= l.min[1];
/** The layout a widget of this size draws: the chosen one where it can be drawn, else (and on auto) the size's own. */
export function widgetLayout(chosen, cols, rows) {
	const l = LAYOUTS.find((x) => x.id === chosen && x.surfaces.includes('widget'));
	return l && widgetHolds(l, cols, rows) ? l : LAYOUTS.find((x) => x.id === widgetAuto(cols, rows).layout);
}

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
	bar: 'Bar: a classic horizontal ProgressBar with our own drawable, through AndroidRemoteViews. It fills itself, so the widget’s real width need not be known (with SizeMode.Responsive, LocalSize is the declared step, not the real size). Rounded ends; the level’s colour set from code (setProgressTintList, Android 12); the pace tick is the bar’s secondary progress, a 2 dp line at the end of a drawable scaled to it. Tried on an S22+ (Android 16): draws as here. Glance’s own LinearProgressIndicator has square ends and no tick.',
	pips: 'Segments: ten Boxes with defaultWeight, lit up to the percent, and a mark under the segment even use has reached. No size to work out, no bitmap.',
	ring: 'Ring: a classic ProgressBar with a ring drawable that fills by level (shape ring, useLevel), through AndroidRemoteViews, its colour set from code; the number is a TextView in the same frame, and the pace tick an image turned by its level (a rotate drawable, setImageLevel). No bitmap. Tried on an S22+ (Android 16): draws as here, but with butt ends, since a ring shape has no round caps.',
};

// The surfaces --------------------------------------------------------------------------------------------

// Detail as a choice: sparse (1) or full (3). Auto takes it from the surface and its density; 2 (with resets) is
// a step only auto lands on, when a widget has room for the reset times and not for the rest.
const CHOSEN = { sparse: 1, full: 3 };
const DETAIL = { dock: { roomy: 3, tight: 1 }, widget: { roomy: 3, tight: 3 }, page: { roomy: 3, tight: 3 } };

function attrs(surface, l, view, { density, detail, meter: m, link = 'up' }) {
	const d = CHOSEN[detail] ?? DETAIL[surface][density];
	return `data-surface="${surface}" data-layout="${l.id}" data-udensity="${density}" data-detail="${d}"${CHOSEN[detail] ? '' : ' data-detail-auto'} data-meter="${m}"${faded(view, link) ? ' data-old' : ''}`;
}

const body = (l, view, m) =>
	`<div class="gj-u-body" data-layout="${l.id}"${view.accounts.length > 3 ? ' data-wrap' : ''} style="--n:${Math.min(view.accounts.length, 3)}">${l.draw(view, { meter: m })}</div>`;
const readAt = (view, link) => (faded(view, link) ? `<small data-old>${icon('wifi-off', 'xs')}${esc(readText(view, link))}</small>` : `<small>${esc(readText(view, link))}</small>`);

/**
 * The open dock at the foot of a side panel. `density`: roomy or tight. `detail`: auto (full when roomy,
 * sparse when tight), sparse or full. `meter`: bar, pips or ring. `link`: the world's (old when not up).
 */
export function usageDockOpen(layout, view, { density = 'roomy', detail = 'auto', meter: m = 'bar', link = 'up' } = {}) {
	const l = layoutOf(layout, 'dock');
	return `<div class="gj-u" ${attrs('dock', l, view, { density, detail, meter: m, link })}>${dockHead(view, link)}${body(l, view, m)}</div>`;
}

/**
 * The home-screen widget, `cols` × `rows` launcher cells: a box of that size and no more. `layout`: one of the
 * list, or auto (the size picks: WIDGET_AUTO); a layout too large for the size gives way to the size's own. With detail auto it shows as much as fits (fitWidgets below).
 */
export function usageWidget(layout, view, { density = 'roomy', detail = 'auto', meter: m = 'bar', cols = 4, rows = 3, link = 'up' } = {}) {
	const l = widgetLayout(layout, cols, rows);
	const head = `<header class="gj-u-head">${icon('gauge', 'xs')}<b>Usage</b><small class="gj-u-cut" hidden></small>${readAt(view, link)}</header>`;
	return `<div class="gj-u" ${attrs('widget', l, view, { density, detail, meter: m, link })} data-cols="${cols}" data-rows="${rows}"${layout === 'auto' ? ' data-layout-auto' : ''} style="--cols:${cols};--rows:${rows}" data-total="${view.accounts.length}">${head}${body(l, view, m)}</div>`;
}

/**
 * A stand-in home screen the size of a Galaxy S22+ (384 × 832 dp): four columns of 90 × 95 dp cells as measured, the widget
 * in its cells, app icons in the rest and the launcher's own dock row last. `whole`: the whole screen; else only
 * the widget's rows and the row under it.
 */
export function usageHome(widget, cols, rows, whole) {
	const apps = (n) => Array.from({ length: n }, () => '<i class="gj-ulab-app"></i>').join('');
	return (
		`<div class="gj-home gj-ulab-home"${whole ? ' data-whole' : ''} style="--rows:${rows}">` +
		'<div class="gj-ulab-status"><span>13:02</span><span>5G ▂▄▆ 82 %</span></div>' +
		widget +
		apps((4 - cols) * rows + (whole ? (6 - rows) * 4 : 4)) +
		(whole ? `<div class="gj-ulab-hotseat">${apps(4)}</div>` : '') +
		'</div>'
	);
}

/** The usage page's accounts: every account, in the same layouts, the page's width. */
export function usagePageBody(layout, view, { density = 'roomy', detail = 'full', meter: m = 'bar', link = 'up' } = {}) {
	const l = layoutOf(layout, 'dock');
	return `<div class="gj-u" ${attrs('page', l, view, { density, detail, meter: m, link })}>${body(l, view, m)}</div>`;
}

/**
 * The dock as the choices make it (usagePrefs' values), from `usage` (the app's view, or a gallery picture) and
 * the world's `link`: folded (one line, per account) it is usageKit's, open it is the chosen layout. `look`: the
 * reader opened or folded it on the spot (line, lines or open), else the choice. Nothing without usage, or when
 * the choice leaves no account to show.
 */
export function usageDockFrom(p, { usage, link = 'up', look = p.usageDock } = {}) {
	if (p.usageDock === 'off' || !hasUsage(usage)) return '';
	const view = accountsOf(usage, p.usageWhich);
	if (!hasUsage(view)) return '';
	if (look !== 'open') return usageDock(look, view, link);
	return usageDockOpen(p.usageDockLayout, view, { density: p.usageDensity, detail: p.usageDetail, meter: p.meter, link });
}

/**
 * Where a tap on the dock leaves it: a tap on the folded dock opens it, the chevron folds it (open to the
 * chosen folded look, or one line when open is the choice; per account to one line). `now`: the look drawn.
 */
export function dockAfter(p, now, act) {
	if (act === 'open') return 'open';
	if (now === 'open') return p.usageDock === 'open' ? 'line' : p.usageDock;
	return 'line';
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
