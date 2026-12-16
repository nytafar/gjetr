// Usage (design 10): how much of each account's limits is spent, wherever the phone shows it. Every surface
// draws the same view (android/core UsageShelf → UsageView), so the rules are the same everywhere: a level
// from the percent (warn at 75, critical at 90), clock times instead of ages, a window whose reset has passed
// shows no figure, and an old picture says so. Made-up accounts; labels are aliases.
import { AGENTS } from './fixture.js';
import { agentMark, icon } from './icons.js';
import { esc, galleryBar, pick, row } from './lib.js';
import { notification, shade } from './notifications.js';
import { cap, note } from './pages.js';

// The picture's clock: it is 14:02 on Tuesday. `elapsed` is how far into a weekly window we are (0–1), for pace.
const MARK = { claude: 'claude-code', codex: 'codex' };
const SHORT = { claude: 'Cl', codex: 'Co' };

const ACCOUNTS = [
	{
		id: 'a1', provider: 'claude', label: 'work', plan: 'Team', state: 'ok', running: 2, isDefault: false,
		windows: [
			{ code: '5h', percent: 91, resets: '15:10', before: '11:20' },
			{ code: '7d', percent: 48, resets: 'Fri 09:00', short: 'Fri', elapsed: 0.58 },
		],
	},
	{
		id: 'a2', provider: 'claude', label: 'private', plan: 'Max 5x', state: 'ok', running: 3, isDefault: true,
		windows: [
			{ code: '5h', percent: 62, resets: '17:30', before: '12:40' },
			{ code: '7d', percent: 71, resets: 'Thu 21:00', short: 'Thu', elapsed: 0.44 },
			{ code: 'Fable', percent: 10, resets: 'Thu 21:00' },
		],
	},
	{
		id: 'a3', provider: 'claude', label: 'spare', plan: 'Pro', state: 'blocked', usableAt: '16:40', blockedBy: 'limit', running: 0,
		windows: [
			{ code: '5h', percent: 100, resets: '16:40' },
			{ code: '7d', percent: 34, resets: 'Sun 12:00', elapsed: 0.7 },
		],
	},
	{
		id: 'b1', provider: 'codex', label: 'private', plan: 'Plus', state: 'ok', running: 1, isDefault: true,
		windows: [
			{ code: '5h', percent: 17, resets: '18:45', before: '13:10' },
			{ code: '7d', percent: 3, resets: 'Mon 08:00', short: 'Mon', elapsed: 0.15 },
		],
		credits: { balance: '412 credits' },
	},
	{
		id: 'b2', provider: 'codex', label: 'work', plan: 'Team', state: 'relogin', running: 0,
		windows: [
			{ code: '5h', percent: null, resets: null, rolled: '09:30' },
			{ code: '7d', percent: 22, resets: 'Wed 10:00', elapsed: 0.86, stale: true },
		],
		failing: { why: 'The login on xl has expired. Run codex login there.' },
	},
];

const READ = '14:01';
const level = (p) => (p === null ? 'unknown' : p >= 100 ? 'full' : p >= 90 ? 'critical' : p >= 75 ? 'warn' : 'ok');
const worst = (acc) => acc.windows.reduce((w, x) => (rank(level(x.percent)) > rank(w) ? level(x.percent) : w), 'ok');
const rank = (l) => ['unknown', 'ok', 'warn', 'critical', 'full'].indexOf(l);
/** Ahead of pace: a weekly window spent faster than the time that has gone. */
const ahead = (w) => w.elapsed !== undefined && w.percent !== null && w.percent > w.elapsed * 100 + 10;
const inUse = ACCOUNTS.filter((a) => a.running > 0 || a.isDefault);

const mark = (acc) => `<span class="gj-use-mark" data-provider="${acc.provider}">${agentMark(MARK[acc.provider])}</span>`;

/** One meter. `style`: bar or ring (a setting this page decides). The tick on a weekly bar is where even use would be now. */
function meter(w, style = pick('meter', 'bar')) {
	const l = level(w.percent);
	const p = w.percent ?? 0;
	const tick = w.elapsed !== undefined ? `<i class="gj-use-pace" style="--at:${w.elapsed}"></i>` : '';
	if (style === 'ring')
		return `<span class="gj-use-ring" data-level="${l}" style="--p:${p / 100}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="gj-use-ring-track" cx="18" cy="18" r="15"/><circle class="gj-use-ring-arc" cx="18" cy="18" r="15" pathLength="100"/></svg><b>${w.percent ?? '–'}</b></span>`;
	return `<span class="gj-use-bar" data-level="${l}" style="--p:${p / 100}"><i class="gj-use-fill"></i>${tick}</span>`;
}

const pct = (w) => (w.percent === null ? '–' : `${w.percent} %`);
const resetText = (w) => (w.rolled ? `reset ${w.rolled}` : w.resets ? `↻ ${w.short ?? w.resets}` : '');
/** The same account as a picture saved at 09:14 and drawn at 14:02: each 5h window has reset since, so it has no figure. */
const asOld = (acc) => ({ ...acc, windows: acc.windows.map((w) => (w.before ? { ...w, percent: null, rolled: w.before } : w)) });

// The widget --------------------------------------------------------------------------------------------

/** What the widget says about an account in one line when it is not simply ok. */
function stateLine(acc) {
	if (acc.state === 'blocked') return `<span class="gj-use-state" data-level="full">At the limit · usable ${acc.usableAt}</span>`;
	if (acc.state === 'relogin') return '<span class="gj-use-state" data-level="warn">Needs login on xl</span>';
	return '';
}

/** One account as a widget row: mark, label, then each main window as code, meter and percent. */
function widgetRow(acc, { windows = 2 } = {}) {
	const ws = acc.windows.slice(0, windows);
	const style = pick('meter', 'bar');
	return (
		`<div class="gj-wid-acc" data-state="${acc.state}">` +
		`<div class="gj-wid-who">${mark(acc)}<b>${esc(acc.label)}</b>${acc.running ? `<small>${acc.running} running</small>` : ''}</div>` +
		(stateLine(acc) ||
			`<div class="gj-wid-wins" data-style="${style}">${ws
				.map((w) => `<span class="gj-wid-win" data-level="${level(w.percent)}"${w.stale ? ' data-stale' : ''}><em>${w.code}</em>${meter(w, style)}${style === 'bar' ? `<b>${pct(w)}</b>` : ''}<small>${resetText(w)}</small></span>`)
				.join('')}</div>`) +
		'</div>'
	);
}

/** The headline: the tightest window of each account in use, at most four, as in one line of text. */
function headline(old = false) {
	return inUse
		.map((a) => (old ? asOld(a) : a))
		.map((a) => {
			const w = a.windows.filter((x) => x.percent !== null).sort((x, y) => y.percent - x.percent)[0];
			return { a, w };
		})
		.sort((x, y) => y.w.percent - x.w.percent)
		.slice(0, 4);
}

function widget(size, { old = false } = {}) {
	const foot = old
		? `<footer class="gj-wid-foot" data-old>${icon('wifi-off', 'xs')}<span>read 09:14 · no link to xl</span></footer>`
		: `<footer class="gj-wid-foot"><span>read ${READ}</span></footer>`;
	let body;
	if (size === 'small') {
		body = headline(old)
			.slice(0, 2)
			.map(({ a, w }) => `<div class="gj-wid-line" data-level="${level(w.percent)}">${mark(a)}<span>${esc(a.label)}</span><em>${w.code}</em><b>${pct(w)}</b></div>`)
			.join('');
	} else if (size === 'medium') {
		body = inUse.map((a) => widgetRow(old ? asOld(a) : a)).join('');
	} else {
		body = ['claude', 'codex']
			.map((p) => ACCOUNTS.filter((a) => a.provider === p).map((a) => widgetRow(a)).join(''))
			.join('<hr class="gj-wid-rule">');
	}
	return `<div class="gj-wid" data-size="${size}"${old ? ' data-old' : ''}>${body}${foot}</div>`;
}

const home = (inner, attrs = '') => `<div class="gj-home"${attrs}>${inner}</div>`;

// The usage page ----------------------------------------------------------------------------------------

function windowRow(w) {
	const l = level(w.percent);
	const right = w.rolled ? `reset at ${w.rolled}, not read since` : w.resets ? `resets ${w.resets}` : '';
	const pace = ahead(w) ? '<span class="gj-use-ahead">ahead of pace</span>' : '';
	return (
		`<div class="gj-use-win" data-level="${l}"${w.stale ? ' data-stale' : ''}>` +
		`<span class="gj-use-code">${w.code}</span>${meter(w, 'bar')}<b class="gj-use-pct">${pct(w)}</b>` +
		`<small class="gj-use-when">${right}${pace ? ` · ${pace}` : ''}</small>` +
		'</div>'
	);
}

function card(acc) {
	const chips =
		(acc.isDefault ? '<span class="gj-use-chip">default</span>' : '') +
		(acc.running ? `<span class="gj-use-chip" data-running>${acc.running} running</span>` : '');
	let banner = '';
	if (acc.state === 'blocked') banner = `<p class="gj-use-banner" data-level="full">At its 5-hour limit. Usable again at ${acc.usableAt}.</p>`;
	if (acc.state === 'relogin') banner = `<p class="gj-use-banner" data-level="warn">${esc(acc.failing.why)} The figures below are from before.</p>`;
	return (
		`<article class="gj-use-card" data-state="${acc.state}" data-worst="${worst(acc)}">` +
		`<header class="gj-use-head">${mark(acc)}<div><b>${esc(acc.label)}</b><small>${esc(acc.plan ?? '')}</small></div><span class="gj-use-chips">${chips}</span></header>` +
		banner +
		acc.windows.map(windowRow).join('') +
		(acc.credits ? `<div class="gj-use-credits"><span>Credits</span><b>${esc(acc.credits.balance)}</b></div>` : '') +
		'</article>'
	);
}

function usagePage({ old = false } = {}) {
	const group = (p, title) => `<h3 class="gj-use-group">${title}</h3>${ACCOUNTS.filter((a) => a.provider === p).map(card).join('')}`;
	return (
		'<section class="gj-use-page">' +
		`<header class="gj-use-top"><h2>Usage</h2><span${old ? ' data-old' : ''}>${old ? `${icon('wifi-off', 'xs')} read 09:14 · no link to xl` : `from xl · read ${READ}`}</span></header>` +
		group('claude', 'Claude') +
		group('codex', 'Codex') +
		'<h3 class="gj-use-group">Notes from the host</h3>' +
		'<p class="gj-use-problem">No Codex login found for one agent on mac (its folder has no auth.json).</p>' +
		'</section>'
	);
}

// The session sheet and the list -------------------------------------------------------------------------

function sessionSheet() {
	const acc = ACCOUNTS[0];
	return (
		'<div class="gj-use-sheet">' +
		'<i class="gj-use-grip"></i>' +
		'<h3>Context</h3>' +
		'<div class="gj-use-win" data-level="ok"><span class="gj-use-code">ctx</span><span class="gj-use-bar" data-level="ok" style="--p:.38"><i class="gj-use-fill"></i></span><b class="gj-use-pct">38 %</b><small class="gj-use-when">76k of 200k tokens</small></div>' +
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

// The page ----------------------------------------------------------------------------------------------

export function usagePageGallery(stage) {
	const draw = () => {
		stage.innerHTML =
			note('How much of each account’s limits is spent, from the host that reads them. <b>One picture, five places</b>: the widget, the line in the permanent notification, the usage page, the session’s context sheet and a badge in the agent list. Every place prints <b>clock times</b> (“resets 17:30”, “read 14:01”), not ages, so a picture nobody has redrawn stays true. Colour only when it matters: amber from 75 %, red from 90 % and at the limit.', true) +

			'<h2 class="gal-h">Widget</h2>' +
			note('Drawn from what the phone saved last, with no link needed. Small: the two tightest windows of the accounts in use. Medium: each account in use with 5h and 7d. Large: every account. A tap opens the usage page.') +
			cap('small · 2 × 1', 'the tightest window of each account in use') +
			home(widget('small')) +
			cap('medium · 4 × 2', 'accounts in use: running agents, or the default login') +
			home(widget('medium')) +
			cap('large · 4 × 3', 'every account; one at the limit, one that needs a login') +
			home(widget('large')) +
			cap('old picture', 'read 09:14, drawn 14:02: dimmed, and every 5h window has reset since, so it shows – rather than an old figure') +
			home(widget('small', { old: true }) + widget('medium', { old: true }), ' data-two') +

			'<h2 class="gal-h">The permanent notification</h2>' +
			cap('one line', 'the headline joins what it already says') +
			shade(notification({ collapsed: true, where: 'Connected · 4 need you', title: '', actions: [] }) + notification({ collapsed: true, where: 'Connected · Cl work 5h 91 %', title: '', actions: [] })) +
			cap('opened', 'a third line: the headline, tightest first') +
			shade(notification({ where: 'Connected', title: '4 need you · 5 done · 6 working', text: `xl and mac connected<br>${headline().map(({ a, w }) => `${SHORT[a.provider]} ${esc(a.label)} ${w.code} ${pct(w)}`).join(' · ')}`, call: true, actions: [['Mute 1 h'], ['Disconnect']] })) +

			'<h2 class="gal-h">Usage page</h2>' +
			note('Every account the host knows, grouped by provider, in the host’s order: the default and busy ones first, a login to fix last but still there. On a weekly bar the thin tick is where even use would be by now; past it by more than 10 points says “ahead of pace”. Opens from the widget, the notification and Settings.') +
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
			`<dt>${meter({ percent: 40 }, 'bar')} ok</dt><dd>Under 75 %. Neutral.</dd>` +
			`<dt>${meter({ percent: 80 }, 'bar')} warn</dt><dd>75 % or more. Amber, the colour for what needs you.</dd>` +
			`<dt>${meter({ percent: 93 }, 'bar')} critical</dt><dd>90 % or more. Red.</dd>` +
			`<dt>${meter({ percent: 100 }, 'bar')} full</dt><dd>At the limit; says when it is usable again.</dd>` +
			`<dt>${meter({ percent: null }, 'bar')} unknown</dt><dd>Never read, or the window has reset since. Shows –.</dd>` +
			'</dl>';
	};
	galleryBar('Usage', [{ name: 'meter', label: 'widget meter', options: [['bar', 'bar'], ['ring', 'ring']], value: () => pick('meter', 'bar') }], draw);
	draw();
}
