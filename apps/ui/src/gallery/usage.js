// Usage (design 10): how much of each account's limits is spent, wherever the phone shows it. Every surface
// draws the same view (android/core UsageShelf → UsageView, the shell bridge's `world.usage`), so the rules are
// the same everywhere: a level from the percent (warn at 75, critical at 90), clock times instead of ages, a
// window whose reset has passed shows no figure, and an old picture says so. The view and the small displays
// are usageKit's; the widget, the open dock and the page are usageLayouts' drawings; the choices on this page
// are usagePrefs' own (layout, meter, density, detail, notification), the ones Settings → Usage offers.
//
// In the phone app (`?embed=1&live=1`) this is the usage page alone, drawn from the app's `world.usage` and
// prefs over the shell bridge; its Back goes to the app.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { applyTheme, esc, galleryBar, pick, row, topBar, useLive } from './lib.js';
import { notification, shade } from './notifications.js';
import { cap, note } from './pages.js';
import { startLive } from '../shell/live.ts';
import { fitWidgets, usageDockFrom, usageHome, usagePageBody, usageWidget } from './usageLayouts.js';
import { usageChoice, usagePref, usagePrefs } from './usagePrefs.js';
import {
	CONTEXT, EMOJI, SHORT, dot, failText, faded, hasUsage, headline, hot, mainOf, mark, meter, num, pct, readText, resetText, stateText, usageButton, usagePop, usageScene,
	usageView, who,
} from './usageKit.js';

const isLive = new URLSearchParams(location.search).get('live') === '1';
const prefs = () => usagePrefs(pick);
const drawn = (p) => ({ density: p.usageDensity, detail: p.usageDetail, meter: p.meter });
/** Every account in a picture (the page lists them all). */
const allOf = (scene = 'live') => usageScene(scene).usage;

// The widget --------------------------------------------------------------------------------------------
// One widget, drawn by usageLayouts at the size it is given; the lab has every size and layout beside each other.

function widgetAt(cols, rows, scene = 'live') {
	const p = prefs();
	return usageHome(usageWidget(p.usageWidgetLayout, usageView({ scene, which: p.usageWhich }), { ...drawn(p), cols, rows, link: usageScene(scene).link }), cols, rows, false);
}

// The usage page ----------------------------------------------------------------------------------------

/** What the host had to say: its problems, then each account whose last read failed. */
function hostNotes(view) {
	const lines = [
		...view.problems.map((x) => `<p class="gj-use-problem"><b>${esc(x.source)}</b> · ${esc(x.message)}</p>`),
		...view.accounts.filter((a) => a.failing && !(a.state === 'relogin' && a.failing.kind === 'login')).map((a) => `<p class="gj-use-problem"><b>${esc(who(a))}</b> · ${esc(failText(a))}</p>`),
	];
	return lines.length ? `<h3 class="gj-use-group">Notes from the host</h3>${lines.join('')}` : '';
}

/**
 * Every account the host knows, in the layout and meter chosen, and under them what the host had to say.
 * `view`: the app's usage (absent: none came); `link`: the world's. `back`: the page's own way out (the app's).
 */
function usagePage(view, link, { back = false } = {}) {
	const p = prefs();
	const old = view ? faded(view, link) : false;
	const top =
		`<header class="gj-use-top"${back ? ' data-back' : ''}>` +
		(back ? `<a class="gj-iconbtn" href="index.html" data-go="back" aria-label="Back">${icon('arrow-left')}</a>` : '') +
		'<h2>Usage</h2>' +
		(view && (hasUsage(view) || view.readAt) ? `<span${old ? ' data-old' : ''}>${old ? `${icon('wifi-off', 'xs')} ` : ''}${esc(readText(view, link, { from: true }))}</span>` : '') +
		'</header>';
	if (!hasUsage(view)) {
		const host = view?.host ? `The host (${view.host})` : 'The host';
		return (
			`<section class="gj-use-page" data-none>${top}` +
			`<p class="gj-use-none">No usage to show. ${esc(host)} has sent none: it may not read usage, or it has found no Claude or Codex account${link === 'up' ? '' : ', and there is no link to it now'}.</p>` +
			(view ? hostNotes(view) : '') +
			'</section>'
		);
	}
	return `<section class="gj-use-page">${top}${usagePageBody(p.usageDockLayout, view, { density: p.usageDensity, detail: 'full', meter: p.meter, link })}${hostNotes(view)}</section>`;
}

// The session sheet and the list -------------------------------------------------------------------------

/** One window as the sheet lists it: code, bar, percent, and when it resets. */
function windowRow(w) {
	const right = w.rolled ? `reset at ${w.rolled}, not read since` : w.reset ? `resets ${w.reset}` : '';
	return (
		`<div class="gj-use-win" data-level="${w.level}"${w.stale ? ' data-stale' : ''}>` +
		`<span class="gj-use-code">${esc(w.code)}</span>${meter(w, 'bar')}<b class="gj-use-pct">${pct(w)}</b>` +
		`<small class="gj-use-when">${right}${w.pace?.ahead ? ' · <span class="gj-use-ahead">ahead of pace</span>' : ''}</small>` +
		'</div>'
	);
}

const PROVIDER = { claude: 'Claude', codex: 'Codex' };
const account = (provider, label) => allOf().accounts.find((a) => a.provider === provider && a.label === label);

function sessionSheet() {
	const acc = account('claude', 'work');
	return (
		'<div class="gj-use-sheet">' +
		'<i class="gj-use-grip"></i>' +
		'<h3>Context</h3>' +
		`<div class="gj-use-win" data-level="ok"><span class="gj-use-code">ctx</span>${meter({ percent: CONTEXT.percent })}<b class="gj-use-pct">${CONTEXT.percent} %</b><small class="gj-use-when">${CONTEXT.used} of ${CONTEXT.of} tokens</small></div>` +
		`<h3>Account ${mark(acc)} ${esc(acc.label)} <small>${PROVIDER[acc.provider]}${acc.plan ? ` ${esc(acc.plan)}` : ''}${acc.running ? ` · ${acc.running} running` : ''}</small></h3>` +
		acc.windows.map(windowRow).join('') +
		'</div>'
	);
}

/** The badge on an agent's row: only from 75 % (the account's tightest window), or until when it is blocked. */
export function usageBadge(a) {
	if (!a) return '';
	if (a.state === 'blocked') return `<span class="gj-use-badge" data-level="full">until ${esc(a.usableAt ?? '–')}</span>`;
	const w = a.tight;
	return w && hot(w.level) ? `<span class="gj-use-badge" data-level="${w.level}">${esc(w.code)} ${pct(w)}</span>` : '';
}

const BADGED = [
	['t7', 'work'],
	['t32', 'work'],
	['t13', 'private'],
	['t42', 'spare'],
];

function listRows() {
	return BADGED.map(([addr, label]) => row(AGENTS.find((x) => x.addr === addr), { badge: usageBadge(account('claude', label)) })).join('');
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

const inboxLines = (view) =>
	view.accounts
		.map((a) => {
			const w = a.tight;
			const l = a.state === 'relogin' ? 'unknown' : a.level;
			const st = stateText(a);
			return `${EMOJI[l]} ${SHORT[a.provider]} ${esc(a.label)} · ${esc(st || (w ? `${w.code} ${pct(w)} · ${resetText(w)}` : '–'))}`;
		})
		.join('<br>');

function notificationSection() {
	const mode = usageChoice(pick, 'usageNote');
	const plain = () => shade(notification({ ...STATUS, collapsed: true, where: 'Connected · 4 need you', title: '', actions: [] }));
	const live = usageView();
	const old = usageView({ scene: 'old' });
	const top = headline(live, 1)[0];
	const head =
		'<h2 class="gal-h">The permanent notification</h2>' +
		note('<b>Android has no way for an app to hold its notification opened</b>: it sits folded until it is pulled open (to be confirmed on a device). So what should be seen without a touch is in the folded line. That line is already our own row today (note_status.xml: the counts and the call button, 48 dp high from Android 12, under the system’s head). <b>Proposed:</b> the row becomes usage and the counts move up into the head’s line: a cell per account in use with its label and its tightest window (which one, the figure, a bar), the tightest account first. Opened it is an account per line, 5h and 7d. <b>Always</b> shows it whenever the app is connected; <b>near a limit</b> only while a window is at 75 % or more; <b>off</b> never.');
	if (mode === 'off') return head + cap('off', 'the notification says nothing about usage') + plain();
	const barRows = live.accounts
		.map((a) => `<div class="gj-nbar">${mark(a)}<span class="gj-nbar-name">${esc(a.label)}</span>${mainOf(a).slice(0, 2).map((w) => `<span class="gj-nbar-win" data-level="${w.level}"><em>${esc(w.code)}</em>${meter(w)}<b>${num(w)}</b></span>`).join('')}</div>`)
		.join('');
	const mini = (view) =>
		`<div class="gj-nmini"${view.age === 'old' ? ' data-old' : ''}>${headline(view, 3).map(({ a, w }) => `<span data-level="${a.level}">${mark(a)}<em>${esc(a.label)}</em><i>${esc(w.code)}</i><b>${num(w)}</b>${meter(w)}</span>`).join('')}</div>`;
	return (
		head +
		(mode === 'near' ? cap('near a limit · nothing is', 'every window under 75 %: the line is the agents’ alone') + plain() : '') +
		cap(mode === 'near' ? `near a limit · ${top ? `${top.a.label} is at ${pct(top.w)}` : 'one is'}` : 'folded · as it normally sits', 'our own row under the head: each account’s tightest window as label, window, figure and bar; the call button at its end') +
		shade(customNote({ where: 'Connected · 4 need you', collapsed: true, body: mini(live) })) +
		cap('opened', 'our own body: an account per line, 5h and 7d as bars') +
		shade(customNote({ where: `Connected · ${esc(readText(live))}`, title: STATUS.title, body: `<div class="gj-nbars">${barRows}</div>`, actions: STATUS.actions })) +
		cap('no link', 'the last picture in the faint ink, with when it was read; a window that has reset since shows –') +
		shade(customNote({ where: `Reconnecting… · read ${esc(old.readAt ?? '–')}`, collapsed: true, body: mini(old) })) +
		cap('the same in words', 'the notification’s own text, for where our layout is not drawn (a watch): InboxStyle, one line per account') +
		shade(notification({ ...STATUS, text: `desktop and mac connected<br>${inboxLines(allOf())}` }))
	);
}

// Where usage lives in the frame -------------------------------------------------------------------------------

function panelFoot(dockLook) {
	const usage = allOf();
	return (
		'<div class="gj-use-frame gj-use-foot">' +
		'<div class="gj-use-fake-list"></div>' +
		usageDockFrom({ ...prefs(), usageDock: dockLook }, { usage }) +
		`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent>${icon('plus', 's')}New agent</button>${usageButton(dockLook === 'off', usage)}` +
		`<button class="gj-iconbtn gj-bell" role="switch" aria-checked="true" aria-label="Notifications">${icon('bell')}</button>` +
		`<a class="gj-iconbtn" href="settings.html" aria-label="Settings">${icon('settings')}</a></footer>` +
		'</div>'
	);
}

function framesSection() {
	const bar = (usage, files = 3) => `<div class="gj-use-frame gj-use-barframe">${topBar({ agent: FOCUSED, lines: 'two', view: 'native', waiting: '', usage, files })}</div>`;
	return (
		'<h2 class="gal-h">In the frame</h2>' +
		note('Usage has its own way in, not only through Settings: a gauge at the foot of the workspace panel, beside the bell and Settings (New agent is wide enough to give up the room). It has a dot when an account in use is at 75 % or more. Over it, a dock that can stay: folded to one line, one thin line per account, or open. A tap on the folded dock opens it, its chevron folds it, and its head opens the usage page. Which panel it sits in, and how much it shows, is Settings → Usage. With no usage from the host there is no dock, and the gauge is the plain icon. On a tablet or a desktop window this is the default place: see <a href="tablet.html?usage=line">the tablet</a>, Usage.') +
		cap('the foot, no dock', 'New agent, the gauge, the bell, Settings: with the dock off, the gauge is the meter of the tightest window') +
		panelFoot('off') +
		cap('dock · one line', 'the default: each account in use as its mark and the percent of its tightest window; a tap folds it out') +
		panelFoot('line') +
		cap('dock · per account', 'a thin line each: the tightest window as a bar') +
		panelFoot('lines') +
		cap('dock · open', 'each account in use in the chosen layout, with when its windows reset') +
		panelFoot('open') +
		'<h2 class="gal-h">In the top bar</h2>' +
		note('The other place: always on screen, at the right of the top bar beside the files the conversation links (the reader, pending), the switch to the terminal and the call. The Claude app shows context there and usage one tap further; we can do the same, and give the prompt box’s context a new home when the box gets dictation. Settings → Usage → In the top bar. Held back in the app: a phone’s bar has no room yet.') +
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

// The page in the app ------------------------------------------------------------------------------------

/** The usage page in the phone app: the app's usage and choices; Back and the links are the app's. */
function livePage(stage) {
	const live = startLive(() => {
		if (!live.data || !live.prefs) return;
		document.getElementById('gal')?.remove();
		applyTheme();
		stage.innerHTML = usagePage(live.data.usage, live.data.link ?? 'up', { back: true });
		document.documentElement.dataset.ready = '1';
	});
	if (!live) return;
	useLive(live);
	stage.addEventListener(
		'click',
		(e) => {
			const t = e.target.closest('[data-go]');
			if (!t) return;
			e.preventDefault();
			e.stopPropagation();
			live.post({ v: 1, t: 'go', to: t.dataset.go });
		},
		true,
	);
}

// The page ----------------------------------------------------------------------------------------------

export function usagePageGallery(stage) {
	if (isLive) return livePage(stage);
	const draw = () => {
		stage.innerHTML =
			note('How much of each account’s limits is spent, from the host that reads them. <b>One picture, many places</b>: the widget, the permanent notification, a dock in a side panel, the top bar, the usage page, the session’s context sheet and a badge in the agent list. Every place prints <b>clock times</b> (“resets 16:30”, “read 13:01”), not ages, so a picture nobody has redrawn stays true. Colour only when it matters: amber from 75 %, red from 90 % and at the limit. Every drawing here is the app’s own view of the host’s usage (fixtures/bridge/shell). The choices above are usagePrefs’ own: the <b>layout</b> (the open dock and the page; the widget’s is its size’s unless one is chosen), the <b>meter</b>, <b>density</b> and <b>detail</b> hold everywhere usage is drawn.', true) +

			'<h2 class="gal-h">Widget</h2>' +
			note('One widget, drawn from what the phone saved last, with no link needed. <b>Its size decides what it shows</b>: resized on the home screen it steps from each account’s tightest window to every window with its reset. A tap opens the usage page. Every size and layout beside each other: the <a href="usage-lab.html">usage lab</a>.') +
			cap('2 × 1 and 4 × 1', 'one row: the tightest window of each account in use, tightest first') +
			widgetAt(2, 1) +
			widgetAt(4, 1) +
			cap('4 × 2', 'accounts down, 5h and 7d across') +
			widgetAt(4, 2) +
			cap('4 × 3', 'the same with the reset times and what else there is to say') +
			widgetAt(4, 3) +
			cap('old picture', 'read 13:01, drawn 18:00 with no link: the faint ink, and every 5h window has reset since, so it shows – rather than an old figure') +
			widgetAt(4, 2, 'old') +

			notificationSection() +
			framesSection() +

			'<h2 class="gal-h">Usage page</h2>' +
			note('Every account the host knows, in the host’s order: the default and busy ones first, a login to fix last but still there. On a weekly bar the thin tick is where even use would be by now; past it by more than 10 points says “ahead of pace”. Under the accounts, what the host had to say: its problems, and each account whose last read failed. In the app the gauge, the dock’s head and Settings → Usage open it.') +
			cap('live') +
			`<div class="gj-use-frame">${usagePage(allOf(), usageScene().link)}</div>` +
			cap('trouble', 'an account at its limit, one near it, a login gone and a read that failed') +
			`<div class="gj-use-frame">${usagePage(allOf('trouble'), usageScene('trouble').link)}</div>` +
			cap('no link', 'the same page from what was saved') +
			`<div class="gj-use-frame" data-old>${usagePage(allOf('old'), usageScene('old').link)}</div>` +
			cap('no usage', 'the host sent none: no dock, a plain gauge, and the page says so') +
			`<div class="gj-use-frame">${usagePage({ ...allOf(), readAt: null, age: 'none', total: 0, accounts: [], problems: [] }, 'up')}</div>` +

			'<h2 class="gal-h">Session context sheet</h2>' +
			note('Today the sheet lists Codex’s limits as name and percent. It becomes the windows of the account this agent runs on, Claude or Codex, under the context it already shows. Not in the app yet: the pages are not told which account an agent runs on.') +
			`<div class="gj-use-frame">${sessionSheet()}</div>` +

			'<h2 class="gal-h">Agent list</h2>' +
			note('A badge only from 75 %, on agents whose account is near or at its limit. Nothing below that: the list is about the agents. Not in the app yet, for the same reason as the sheet.') +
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
