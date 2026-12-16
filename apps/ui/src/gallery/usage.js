// Usage (design 10): how much of each account's limits is spent, wherever the phone shows it. Every surface
// draws the same view (android/core UsageShelf → UsageView), so the rules are the same everywhere: a level
// from the percent (warn at 75, critical at 90), clock times instead of ages, a window whose reset has passed
// shows no figure, and an old picture says so. The accounts and the small displays are usageKit's.
// The widget, the open dock and the page are usageLayouts' drawings; the choices on this page are usagePrefs'
// own (layout, meter, density, detail, notification), the ones Settings → Usage offers.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { esc, galleryBar, pick, row, topBar } from './lib.js';
import { notification, shade } from './notifications.js';
import { cap, note } from './pages.js';
import { fitWidgets, usageDockFrom, usageHome, usagePageBody, usageWidget } from './usageLayouts.js';
import { usageChoice, usagePref, usagePrefs } from './usagePrefs.js';
import {
	ACCOUNTS, CONTEXT, EMOJI, READ, SHORT, ahead, dot, headline, inUse, level, mark, meter, pct, resetText, stateText, tightest, usageButton, usagePop, usageView, who,
} from './usageKit.js';

const prefs = () => usagePrefs(pick);
const drawn = (p) => ({ density: p.usageDensity, detail: p.usageDetail, meter: p.meter });

// The widget --------------------------------------------------------------------------------------------
// One widget, drawn by usageLayouts at the size it is given; the lab has every size and layout beside each other.

function widgetAt(cols, rows, scene = 'live') {
	const p = prefs();
	return usageHome(usageWidget(p.usageWidgetLayout, usageView({ scene, which: p.usageWhich }), { ...drawn(p), cols, rows }), cols, rows, false);
}

// The usage page ----------------------------------------------------------------------------------------

/** Every account the host knows, in the layout and meter chosen, and under them what the host had to say. */
function usagePage({ old = false } = {}) {
	const p = prefs();
	const failing = ACCOUNTS.filter((a) => a.failing).map((a) => `<p class="gj-use-problem">${esc(who(a))}: ${esc(a.failing.why)}</p>`).join('');
	return (
		'<section class="gj-use-page">' +
		`<header class="gj-use-top"><h2>Usage</h2><span${old ? ' data-old' : ''}>${old ? `${icon('wifi-off', 'xs')} read 09:14 · no link to xl` : `from xl · read ${READ}`}</span></header>` +
		usagePageBody(p.usageDockLayout, usageView({ scene: old ? 'old' : 'live', which: 'all' }), { density: p.usageDensity, detail: 'full', meter: p.meter }) +
		'<h3 class="gj-use-group">Notes from the host</h3>' +
		failing +
		'<p class="gj-use-problem">No Codex login found for one agent on mac (its folder has no auth.json).</p>' +
		'</section>'
	);
}

// The session sheet and the list -------------------------------------------------------------------------

/** One window as the sheet lists it: code, bar, percent, and when it resets. */
function windowRow(w) {
	const l = level(w.percent);
	const right = w.rolled ? `reset at ${w.rolled}, not read since` : w.resets ? `resets ${w.resets}` : '';
	return (
		`<div class="gj-use-win" data-level="${l}"${w.stale ? ' data-stale' : ''}>` +
		`<span class="gj-use-code">${w.code}</span>${meter(w, 'bar')}<b class="gj-use-pct">${pct(w)}</b>` +
		`<small class="gj-use-when">${right}${ahead(w) ? ' · <span class="gj-use-ahead">ahead of pace</span>' : ''}</small>` +
		'</div>'
	);
}

function sessionSheet() {
	const acc = ACCOUNTS[0];
	return (
		'<div class="gj-use-sheet">' +
		'<i class="gj-use-grip"></i>' +
		'<h3>Context</h3>' +
		`<div class="gj-use-win" data-level="ok"><span class="gj-use-code">ctx</span>${meter({ percent: CONTEXT.percent })}<b class="gj-use-pct">${CONTEXT.percent} %</b><small class="gj-use-when">${CONTEXT.used} of ${CONTEXT.of} tokens</small></div>` +
		`<h3>Account ${mark(acc)} ${esc(acc.label)} <small>Claude ${esc(acc.plan)} · 2 running</small></h3>` +
		acc.windows.map(windowRow).join('') +
		'</div>'
	);
}

const BADGED = [
	['t7', ACCOUNTS[0], '5h'],
	['t32', ACCOUNTS[0], '5h'],
	['t13', ACCOUNTS[1], null],
	['t42', ACCOUNTS[2], 'blocked'],
];

function listRows() {
	return BADGED.map(([addr, acc, which]) => {
		const agent = AGENTS.find((x) => x.addr === addr);
		let badge = '';
		if (which === 'blocked') badge = `<span class="gj-use-badge" data-level="full">until ${acc.usableAt}</span>`;
		else if (which) {
			const w = acc.windows.find((x) => x.code === which);
			badge = `<span class="gj-use-badge" data-level="${level(w.percent)}">${w.code} ${w.percent} %</span>`;
		}
		return row(agent, { badge });
	}).join('');
}

// The permanent notification --------------------------------------------------------------------------------
// Bars need our own layout inside the system's frame (DecoratedCustomViewStyle), as the call button already has:
// a row of 48 dp when folded (setCustomContentView), an account per line when opened (setCustomBigContentView).
// Android's own styles carry text only; that text stays behind the layout, an account per line (InboxStyle),
// the dots as emoji. usageNote says when: off, always, or only near a limit.

const STATUS = { where: 'Connected', title: '4 need you · 5 done · 6 working', call: true, actions: [['Mute 1 h'], ['Disconnect']] };

/** A notification with our own body under the system's head (a custom view), the way the call button is drawn. */
function customNote({ where, title = '', body, collapsed = false, actions = [] }) {
	return (
		`<article class="gj-note"${collapsed ? ' data-collapsed' : ''}>` +
		`<header class="gj-note-head"><svg class="gj-note-app" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21V8.5a4.5 4.5 0 0 1 9 0V10"/></svg><span>Gjetr</span><span>${where}</span>${icon('chevron-down', 'xs')}</header>` +
		(title ? `<div class="gj-note-body"><div class="gj-note-text"><b>${title}</b></div><button class="gj-note-call" aria-label="Call CoS">${icon('phone', 's')}</button></div>` : '') +
		// Folded, the call button stays at the end of the row: it is the shortest way to a call.
		(collapsed ? `<div class="gj-note-fold">${body}<button class="gj-note-call" aria-label="Call CoS">${icon('phone', 's')}</button></div>` : body) +
		(actions.length ? `<footer class="gj-note-actions">${actions.map(([t]) => `<button>${t}</button>`).join('')}</footer>` : '') +
		'</article>'
	);
}

const inboxLines = () =>
	ACCOUNTS.map((a) => {
		const w = tightest(a);
		const l = a.state === 'blocked' ? 'full' : a.state === 'relogin' ? 'unknown' : level(w.percent);
		const st = stateText(a);
		return `${EMOJI[l]} ${SHORT[a.provider]} ${esc(a.label)} · ${st || `${w.code} ${pct(w)} · ${resetText(w)}`}`;
	}).join('<br>');

function notificationSection() {
	const mode = usageChoice(pick, 'usageNote');
	const plain = () => shade(notification({ ...STATUS, collapsed: true, where: 'Connected · 4 need you', title: '', actions: [] }));
	const head =
		'<h2 class="gal-h">The permanent notification</h2>' +
		note('<b>Android has no way for an app to hold its notification opened</b>: it sits folded until it is pulled open (to be confirmed on a device). So what should be seen without a touch is in the folded line. That line is already our own row today (note_status.xml: the counts and the call button, 48 dp high from Android 12, under the system’s head). <b>Proposed:</b> the row becomes usage and the counts move up into the head’s line: a cell per account in use with its label and its tightest window (which one, the figure, a bar), the tightest account first. Opened it is an account per line, 5h and 7d. <b>Always</b> shows it whenever the app is connected; <b>near a limit</b> only while a window is at 75 % or more; <b>off</b> never.');
	if (mode === 'off') return head + cap('off', 'the notification says nothing about usage') + plain();
	const barRows = inUse
		.map((a) => {
			const ws = a.windows.slice(0, 2);
			return `<div class="gj-nbar">${mark(a)}<span class="gj-nbar-name">${esc(a.label)}</span>${ws.map((w) => `<span class="gj-nbar-win" data-level="${level(w.percent)}"><em>${w.code}</em>${meter(w)}<b>${w.percent ?? '–'}</b></span>`).join('')}</div>`;
		})
		.join('');
	const mini = (old = false) =>
		`<div class="gj-nmini"${old ? ' data-old' : ''}>${headline(old, 3).map(({ a, w }) => `<span data-level="${level(w.percent)}">${mark(a)}<em>${esc(a.label)}</em><i>${w.code}</i><b>${w.percent ?? '–'}</b>${meter(w)}</span>`).join('')}</div>`;
	return (
		head +
		(mode === 'near' ? cap('near a limit · nothing is', 'every window under 75 %: the line is the agents’ alone') + plain() : '') +
		cap(mode === 'near' ? 'near a limit · work is at 91 %' : 'folded · as it normally sits', 'our own row under the head: each account’s tightest window as label, window, figure and bar; the call button at its end') +
		shade(customNote({ where: 'Connected · 4 need you', collapsed: true, body: mini() })) +
		cap('opened', 'our own body: an account per line, 5h and 7d as bars') +
		shade(customNote({ where: 'Connected · read 14:01', title: STATUS.title, body: `<div class="gj-nbars">${barRows}</div>`, actions: STATUS.actions })) +
		cap('no link', 'the last picture in the faint ink, with when it was read; a window that has reset since shows –') +
		shade(customNote({ where: 'Reconnecting… · read 09:14', collapsed: true, body: mini(true) })) +
		cap('the same in words', 'the notification’s own text, for where our layout is not drawn (a watch): InboxStyle, one line per account') +
		shade(notification({ ...STATUS, text: `xl and mac connected<br>${inboxLines()}` }))
	);
}

// Where usage lives in the frame -------------------------------------------------------------------------------

function panelFoot(dockLook) {
	return (
		'<div class="gj-use-frame gj-use-foot">' +
		'<div class="gj-use-fake-list"></div>' +
		usageDockFrom({ ...prefs(), usageDock: dockLook }) +
		`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent>${icon('plus', 's')}New agent</button>${usageButton(dockLook === 'off')}` +
		`<button class="gj-iconbtn gj-bell" role="switch" aria-checked="true" aria-label="Notifications">${icon('bell')}</button>` +
		`<a class="gj-iconbtn" href="settings.html" aria-label="Settings">${icon('settings')}</a></footer>` +
		'</div>'
	);
}

function framesSection() {
	const bar = (usage, files = 3) => `<div class="gj-use-frame gj-use-barframe">${topBar({ agent: FOCUSED, lines: 'two', view: 'native', waiting: '', usage, files })}</div>`;
	return (
		'<h2 class="gal-h">In the frame</h2>' +
		note('Usage has its own way in, not only through Settings: a gauge at the foot of the workspace panel, beside the bell and Settings (New agent is wide enough to give up the room). It has a dot when an account in use is at 75 % or more. Over it, a dock that can stay: folded to one line, one thin line per account, or open. Which panel it sits in, and how much it shows, is Settings → Usage. On a tablet or a desktop window this is the default place: see <a href="tablet.html?usage=line">the tablet</a>, Usage.') +
		cap('the foot, no dock', 'New agent, the gauge, the bell, Settings: with the dock off, the gauge is the meter of the tightest window') +
		panelFoot('off') +
		cap('dock · one line', 'the default: each account in use as its mark and the percent of its tightest window; a tap folds it out') +
		panelFoot('line') +
		cap('dock · per account', 'a thin line each: the tightest window as a bar') +
		panelFoot('lines') +
		cap('dock · open', 'each account in use with 5h, 7d and when they reset') +
		panelFoot('open') +
		'<h2 class="gal-h">In the top bar</h2>' +
		note('The other place: always on screen, at the right of the top bar beside the files the conversation links (the reader, pending), the switch to the terminal and the call. The Claude app shows context there and usage one tap further; we can do the same, and give the prompt box’s context a new home when the box gets dictation. Settings → Usage → In the top bar.') +
		cap('bars', 'one little bar per account in use, like a signal icon') +
		bar('bars') +
		cap('ring', 'the tightest window') +
		bar('ring') +
		cap('%', 'its mark and number') +
		bar('pct') +
		cap('context', 'this session’s context as the ring; the dot says an account in use is near its limit') +
		bar('context') +
		cap('a tap', 'the context, the accounts in use, and the way to the page') +
		`<div class="gj-use-frame gj-use-barframe" data-pop>${topBar({ agent: FOCUSED, lines: 'two', view: 'native', waiting: '', usage: 'context', files: 3 })}${usagePop()}</div>`
	);
}

// The page ----------------------------------------------------------------------------------------------

export function usagePageGallery(stage) {
	const draw = () => {
		stage.innerHTML =
			note('How much of each account’s limits is spent, from the host that reads them. <b>One picture, many places</b>: the widget, the permanent notification, a dock in a side panel, the top bar, the usage page, the session’s context sheet and a badge in the agent list. Every place prints <b>clock times</b> (“resets 17:30”, “read 14:01”), not ages, so a picture nobody has redrawn stays true. Colour only when it matters: amber from 75 %, red from 90 % and at the limit. The choices above are usagePrefs’ own: the <b>layout</b> (the open dock and the page; the widget’s is its size’s unless one is chosen), the <b>meter</b>, <b>density</b> and <b>detail</b> hold everywhere usage is drawn.', true) +

			'<h2 class="gal-h">Widget</h2>' +
			note('One widget, drawn from what the phone saved last, with no link needed. <b>Its size decides what it shows</b>: resized on the home screen it steps from each account’s tightest window to every window with its reset. A tap opens the usage page. Every size and layout beside each other: the <a href="usage-lab.html">usage lab</a>.') +
			cap('2 × 1 and 4 × 1', 'one row: the tightest window of each account in use, tightest first') +
			widgetAt(2, 1) +
			widgetAt(4, 1) +
			cap('4 × 2', 'accounts down, 5h and 7d across') +
			widgetAt(4, 2) +
			cap('4 × 3', 'the same with the reset times and what else there is to say') +
			widgetAt(4, 3) +
			cap('old picture', 'read 09:14, drawn 14:02: the faint ink, and every 5h window has reset since, so it shows – rather than an old figure') +
			widgetAt(4, 2, 'old') +

			notificationSection() +
			framesSection() +

			'<h2 class="gal-h">Usage page</h2>' +
			note('Every account the host knows, grouped by provider, in the host’s order: the default and busy ones first, a login to fix last but still there. On a weekly bar the thin tick is where even use would be by now; past it by more than 10 points says “ahead of pace”.') +
			cap('live') +
			`<div class="gj-use-frame">${usagePage()}</div>` +
			cap('no link', 'the same page from what was saved') +
			`<div class="gj-use-frame" data-old>${usagePage({ old: true })}</div>` +

			'<h2 class="gal-h">Session context sheet</h2>' +
			note('Today the sheet lists Codex’s limits as name and percent. It becomes the windows of the account this agent runs on, Claude or Codex, under the context it already shows.') +
			`<div class="gj-use-frame">${sessionSheet()}</div>` +

			'<h2 class="gal-h">Agent list</h2>' +
			note('A badge only from 75 %, on agents whose account is near or at its limit. Nothing below that: the list is about the agents.') +
			`<div class="gj-use-frame gj-use-list" data-ind="${pick('ind', 'ring')}" data-density="${pick('density', 'roomy')}">${listRows()}</div>` +

			'<h2 class="gal-h">Levels</h2>' +
			'<dl class="gj-legend" data-wide>' +
			`<dt>${meter({ percent: 40 })} ${dot('ok')} ok</dt><dd>Under 75 %. Neutral.</dd>` +
			`<dt>${meter({ percent: 80 })} ${dot('warn')} warn</dt><dd>75 % or more. Amber, the colour for what needs you.</dd>` +
			`<dt>${meter({ percent: 93 })} ${dot('critical')} critical</dt><dd>90 % or more. Red.</dd>` +
			`<dt>${meter({ percent: 100 })} ${dot('full')} full</dt><dd>At the limit; says when it is usable again.</dd>` +
			`<dt>${meter({ percent: null })} ${dot('unknown')} unknown</dt><dd>Never read, or the window has reset since. Shows –.</dd>` +
			'</dl>';
		fitWidgets(stage);
	};
	galleryBar(
		'Usage',
		[
			...[['usageDockLayout', 'layout'], ['usageWidgetLayout', 'widget'], ['meter', 'meter'], ['usageDensity', 'density'], ['usageDetail', 'detail'], ['usageNote', 'notification']].map(([id, label]) => {
				const p = usagePref(id);
				return { name: id, label, options: p.options.map(([v, t]) => [v, t.toLowerCase()]), value: () => usageChoice(pick, id) };
			}),
		],
		draw,
	);
	draw();
}
