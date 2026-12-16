// Usage (design 10), the pieces every page draws it with: made-up accounts, the rules (level, pace, a window
// that has reset), and the small displays that live elsewhere in the frame: the dock at the foot of a panel,
// the entry in the top bar with its popover, and the button at the foot of the workspace panel.
// No imports from lib.js, which draws the top bar with these.
import { agentMark, icon } from './icons.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const MARK = { claude: 'claude-code', codex: 'codex' };
export const SHORT = { claude: 'Cl', codex: 'Co' };

// The picture's clock: it is 14:02 on Tuesday. `elapsed` is how far into a weekly window we are (0–1), for pace.
// `before`: when the 5h window had reset by, for the same picture saved at 09:14.
export const ACCOUNTS = [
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
			{ code: 'Fable', percent: 10, resets: 'Thu 21:00', short: 'Thu' },
		],
	},
	{
		id: 'a3', provider: 'claude', label: 'spare', plan: 'Pro', state: 'blocked', usableAt: '16:40', blockedBy: 'limit', running: 0,
		windows: [
			{ code: '5h', percent: 100, resets: '16:40' },
			{ code: '7d', percent: 34, resets: 'Sun 12:00', short: 'Sun', elapsed: 0.7 },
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
			{ code: '7d', percent: 22, resets: 'Wed 10:00', short: 'Wed', elapsed: 0.86, stale: true },
		],
		failing: { why: 'The login on xl has expired. Run codex login there.' },
	},
];

/** This session's context, which the top bar's entry can carry too (the Claude app's way). */
export const CONTEXT = { percent: 38, used: '76k', of: '200k' };

export const READ = '14:01';
const RANK = ['unknown', 'ok', 'warn', 'critical', 'full'];
export const level = (p) => (p === null || p === undefined ? 'unknown' : p >= 100 ? 'full' : p >= 90 ? 'critical' : p >= 75 ? 'warn' : 'ok');
export const worst = (acc) => (acc.state === 'blocked' ? 'full' : acc.windows.reduce((w, x) => (RANK.indexOf(level(x.percent)) > RANK.indexOf(w) ? level(x.percent) : w), 'ok'));
/** Ahead of pace: a weekly window spent faster than the time that has gone, by more than 10 points. */
export const ahead = (w) => w.elapsed !== undefined && w.percent !== null && w.percent > w.elapsed * 100 + 10;
export const inUse = ACCOUNTS.filter((a) => a.running > 0 || a.isDefault);
/** The same account as a picture saved at 09:14 and drawn at 14:02: each 5h window has reset since, so it has no figure. */
export const asOld = (acc) => ({ ...acc, windows: acc.windows.map((w) => (w.before ? { ...w, percent: null, rolled: w.before } : w)) });
/** The window closest to its limit; the account's one number. */
export const tightest = (acc) => acc.windows.filter((x) => x.percent !== null).sort((x, y) => y.percent - x.percent)[0] ?? acc.windows[0];
/** The tightest window of each account in use, tightest first: what one line of text says. */
export const headline = (old = false, n = 4) =>
	inUse
		.map((a) => (old ? asOld(a) : a))
		.map((a) => ({ a, w: tightest(a) }))
		.sort((x, y) => (y.w.percent ?? -1) - (x.w.percent ?? -1))
		.slice(0, n);

export const pct = (w) => (w.percent === null || w.percent === undefined ? '–' : `${w.percent} %`);
export const resetText = (w) => (w.rolled ? `reset ${w.rolled}` : w.resets ? `↻ ${w.short ?? w.resets}` : '');
export const mark = (acc) => `<span class="gj-use-mark" data-provider="${acc.provider}">${agentMark(MARK[acc.provider])}</span>`;
export const who = (acc) => `${SHORT[acc.provider]} ${acc.label}`;
/** A level as a coloured dot, for a line of text that has no room for a bar (and as the emoji Android text would use). */
export const dot = (l) => `<i class="gj-use-dot" data-level="${l}"></i>`;
export const EMOJI = { ok: '🟢', warn: '🟡', critical: '🔴', full: '⛔', unknown: '⚪' };

/** One meter. `style`: bar, ring or pips (ten segments). The tick on a weekly bar is where even use would be by now. */
export function meter(w, style = 'bar') {
	const l = level(w.percent);
	const p = w.percent ?? 0;
	if (style === 'ring') {
		// The svg is turned a quarter back, so the arc and the pace tick both start at the top.
		const at = w.elapsed !== undefined && w.percent !== null && w.percent !== undefined ? `<line class="gj-use-ring-pace" x1="30.6" y1="18" x2="35.4" y2="18" style="--at:${w.elapsed}"/>` : '';
		return `<span class="gj-use-ring" data-level="${l}" style="--p:${p / 100}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="gj-use-ring-track" cx="18" cy="18" r="15"/><circle class="gj-use-ring-arc" cx="18" cy="18" r="15" pathLength="100"/>${at}</svg><b>${w.percent ?? '–'}</b></span>`;
	}
	if (style === 'pips') {
		// Ten segments, the way a widget can draw a meter from boxes alone. The pace mark sits on the segment even use has reached.
		const on = w.percent ? Math.max(1, Math.floor(w.percent / 10)) : 0; // floored: only a full window lights all ten
		const at = w.elapsed !== undefined && w.percent !== null && w.percent !== undefined ? Math.min(9, Math.floor(w.elapsed * 10)) : -1;
		return `<span class="gj-use-pips" data-level="${l}">${Array.from({ length: 10 }, (_, i) => `<i${i < on ? ' data-on' : ''}${i === at ? ' data-pace' : ''}></i>`).join('')}</span>`;
	}
	const tick = w.elapsed !== undefined ? `<i class="gj-use-pace" style="--at:${w.elapsed}"></i>` : '';
	return `<span class="gj-use-bar" data-level="${l}" style="--p:${p / 100}"><i class="gj-use-fill"></i>${tick}</span>`;
}

/** What to say about an account that is not simply usable. */
export function stateText(acc) {
	if (acc.state === 'blocked') return `At the limit · usable ${acc.usableAt}`;
	if (acc.state === 'relogin') return 'Needs login on xl';
	return '';
}

// The view --------------------------------------------------------------------------------------------------
// What every layout draws from (usageLayouts.js): plain data per account, the rules already applied. It is the
// gallery's stand-in for core's UsageView.rows(snapshot, now): a layout never reads an account itself.

const MAIN = ['5h', '7d'];
const HOT = ['warn', 'critical', 'full'];
export const hot = (l) => HOT.includes(l);

/** One window as it is drawn. `scoped`: a model's own window (Fable), beside the account's 5h and 7d. */
export function windowView(w) {
	const known = w.percent !== null && w.percent !== undefined;
	return {
		...w,
		percent: known ? w.percent : null,
		scoped: !MAIN.includes(w.code),
		level: level(w.percent),
		num: known ? String(w.percent) : '–',
		// Clock times, never ages. A window whose reset has passed has no figure and says when it reset.
		reset: w.rolled ? null : (w.resets ?? null),
		resetShort: w.rolled ? null : (w.short ?? w.resets ?? null),
		rolled: w.rolled ?? null,
		stale: Boolean(w.stale),
		pace: known && w.elapsed !== undefined ? { at: w.elapsed, ahead: ahead(w) } : null,
	};
}

/**
 * One account as it is drawn. `level` is its worst; `tight` the window closest to its limit. `notes` are the
 * things said in words, each with the least `detail` that shows it (1 essentials, 2 with resets, 3 everything:
 * the plan, pace in words, credits; the tick on the meter says pace at every detail);
 * `only: 1` marks a note that stands in for something the fuller details draw themselves (a hot window's reset:
 * kind reset for 5h and 7d, reset-scoped for a model's own window, so a layout can leave out the ones it draws).
 */
export function accountView(acc) {
	const windows = acc.windows.map(windowView);
	const blocked = acc.state === 'blocked';
	const relogin = acc.state === 'relogin';
	const notes = [];
	if (blocked) notes.push({ kind: 'state', level: 'full', detail: 1, text: `At the limit · usable ${acc.usableAt}` });
	if (relogin) notes.push({ kind: 'state', level: 'warn', detail: 1, text: 'Needs login on xl' });
	for (const w of windows) {
		if (hot(w.level) && w.reset && !(blocked && w.level === 'full')) notes.push({ kind: w.scoped ? 'reset-scoped' : 'reset', level: w.level, detail: 1, only: 1, text: `${w.code} resets ${w.reset}` });
		if (w.pace?.ahead) notes.push({ kind: 'pace', level: 'ok', detail: 3, text: `${w.code} ahead of pace` });
	}
	if (acc.credits) notes.push({ kind: 'credits', level: 'ok', detail: 3, text: acc.credits.balance });
	const tight = windowView(tightest(acc));
	return {
		id: acc.id,
		provider: acc.provider,
		label: acc.label,
		plan: acc.plan ?? '',
		running: acc.running ?? 0,
		isDefault: Boolean(acc.isDefault),
		state: acc.state,
		usableAt: acc.usableAt ?? null,
		level: blocked ? 'full' : worst(acc),
		tight,
		windows,
		main: windows.filter((w) => !w.scoped),
		scoped: windows.filter((w) => w.scoped),
		notes,
	};
}

/**
 * Later the same afternoon, made up, for the states the accounts in use do not have at 14:02: work has hit its
 * 5h limit with two agents waiting, private is past 75 % with Fable close behind, and Codex needs a login.
 */
const TROUBLE = {
	a1: { state: 'blocked', usableAt: '15:10', blockedBy: 'limit', windows: [{ code: '5h', percent: 100, resets: '15:10' }, { code: '7d', percent: 52, resets: 'Fri 09:00', short: 'Fri', elapsed: 0.58 }] },
	a2: { windows: [{ code: '5h', percent: 78, resets: '17:30', before: '12:40' }, { code: '7d', percent: 74, resets: 'Thu 21:00', short: 'Thu', elapsed: 0.45 }, { code: 'Fable', percent: 86, resets: 'Thu 21:00', short: 'Thu' }] },
	b1: { state: 'relogin', running: 0, windows: [{ code: '5h', percent: null, resets: null, rolled: '13:10' }, { code: '7d', percent: 3, resets: 'Mon 08:00', short: 'Mon', elapsed: 0.15, stale: true }], failing: { why: 'The login on xl has expired. Run codex login there.' } },
};

/**
 * The whole picture for a surface. `scene`: live (14:02, read 14:01), trouble (above) or old (saved 09:14, drawn
 * 14:02 with no link: every 5h window has reset since). `which`: use (the accounts in use) or all.
 */
export function usageView({ scene = 'live', which = 'use' } = {}) {
	const old = scene === 'old';
	const list = (which === 'all' ? ACCOUNTS : inUse).map((a) => (scene === 'trouble' && TROUBLE[a.id] ? { ...a, ...TROUBLE[a.id] } : old ? asOld(a) : a));
	return { old, read: old ? '09:14' : READ, link: old ? 'no link to xl' : '', total: ACCOUNTS.length, accounts: list.map(accountView) };
}

// The dock: usage at the foot of a side panel ------------------------------------------------------------
// `look`: line (one line, every account in use as mark and percent), lines (one thin line per account) or
// open (each account with 5h and 7d). A tap on the line or the chevron opens and closes it; the head opens the page.

export function usageDock(look = 'line', { all = false } = {}) {
	const accounts = all ? ACCOUNTS : inUse;
	if (look === 'line') {
		const parts = headline()
			.map(({ a, w }) => `<span class="gj-dock-part" data-level="${level(w.percent)}">${mark(a)}<b>${w.percent ?? '–'}</b></span>`)
			.join('');
		return `<div class="gj-dock" data-look="line"><button class="gj-dock-line" aria-label="Usage">${icon('gauge', 's')}${parts}<small>${READ}</small>${icon('chevron-up', 'xs')}</button></div>`;
	}
	const head = `<header class="gj-dock-head"><a class="gj-dock-title" href="usage.html">${icon('gauge', 's')}Usage</a><small>read ${READ}</small><button class="gj-iconbtn" aria-label="Fold">${icon('chevron-down', 'xs')}</button></header>`;
	if (look === 'lines') {
		const rows = accounts
			.map((a) => {
				const w = tightest(a);
				const st = stateText(a);
				return `<div class="gj-dock-acc" data-level="${a.state === 'blocked' ? 'full' : level(w.percent)}">${mark(a)}<span class="gj-dock-name">${esc(a.label)}</span>${st ? `<small class="gj-dock-st">${st}</small>` : `${meter(w)}<em>${w.code}</em><b>${pct(w)}</b>`}</div>`;
			})
			.join('');
		return `<div class="gj-dock" data-look="lines">${head}${rows}</div>`;
	}
	const rows = accounts
		.map((a) => {
			const st = stateText(a);
			const wins = a.windows
				.slice(0, 2)
				.map((w) => `<span class="gj-dock-win" data-level="${level(w.percent)}"><em>${w.code}</em>${meter(w)}<b>${pct(w)}</b><small>${resetText(w)}</small></span>`)
				.join('');
			return `<div class="gj-dock-card" data-state="${a.state}"><div class="gj-dock-who">${mark(a)}<b>${esc(a.label)}</b>${a.running ? `<small>${a.running} running</small>` : ''}</div>${st ? `<small class="gj-dock-st" data-level="${a.state === 'blocked' ? 'full' : 'warn'}">${st}</small>` : `<div class="gj-dock-wins">${wins}</div>`}</div>`;
		})
		.join('');
	return `<div class="gj-dock" data-look="open">${head}${rows}</div>`;
}

// The top bar's entry ---------------------------------------------------------------------------------------
// `kind`: bars (one little bar per account in use, like a signal icon), ring (the tightest window), pct (its
// number), context (this session's context as a ring, the way the Claude app shows it; usage is one tap away).

export function usageChip(kind) {
	if (!kind || kind === 'off') return '';
	const top = headline(false, 3);
	const tight = top[0];
	const lv = level(tight.w.percent);
	let inner;
	if (kind === 'bars')
		inner = `<span class="gj-chip-bars">${top.map(({ w }) => `<i data-level="${level(w.percent)}" style="--p:${Math.max(0.12, (w.percent ?? 0) / 100)}"></i>`).join('')}</span>`;
	else if (kind === 'ring') inner = meter(tight.w, 'ring');
	else if (kind === 'pct') inner = `${mark(tight.a)}<b data-level="${lv}">${tight.w.percent}</b>`;
	else inner = `<span class="gj-chip-ctx">${meter({ percent: CONTEXT.percent }, 'ring')}${lv === 'warn' || lv === 'critical' || lv === 'full' ? `<i class="gj-chip-alert" data-level="${lv}"></i>` : ''}</span>`;
	return `<button class="gj-usechip" data-chip="${kind}" aria-label="${kind === 'context' ? 'Context and usage' : 'Usage'}">${inner}</button>`;
}

/** What the entry opens: this session's context, then every account in use as one line, and the way to the page. */
export function usagePop({ context = true } = {}) {
	const ctx = context
		? `<div class="gj-upop-sec"><h4>This session</h4><div class="gj-dock-acc" data-level="ok"><span class="gj-dock-name">Context</span>${meter({ percent: CONTEXT.percent })}<em></em><b>${CONTEXT.percent} %</b></div><small class="gj-upop-sub">${CONTEXT.used} of ${CONTEXT.of} tokens · account ${who(ACCOUNTS[0])}</small></div>`
		: '';
	const rows = inUse
		.map((a) => {
			const w = tightest(a);
			return `<div class="gj-dock-acc" data-level="${level(w.percent)}">${mark(a)}<span class="gj-dock-name">${esc(a.label)}</span>${meter(w)}<em>${w.code}</em><b>${pct(w)}</b></div>`;
		})
		.join('');
	return `<div class="gj-upop">${ctx}<div class="gj-upop-sec"><h4>Accounts in use</h4>${rows}<small class="gj-upop-sub">read ${READ} · 2 more accounts</small></div><a class="gj-upop-go" href="usage.html">Open usage ${icon('chevron-right', 'xs')}</a></div>`;
}

/**
 * The gauge at the foot of the workspace panel, beside the bell and Settings; it opens the usage page. With a
 * dock it is an icon with a dot when an account in use is at 75 % or more. Without one (`meter`) it is the
 * meter itself: an open ring filled to the tightest window of the accounts in use, its number inside.
 */
export function usageButton(asMeter = false) {
	const { a, w } = headline(false, 1)[0];
	const lv = level(w.percent);
	const hot = lv === 'warn' || lv === 'critical' || lv === 'full';
	if (asMeter)
		return (
			`<a class="gj-iconbtn gj-usebtn" data-meter data-level="${lv}" href="usage.html" data-go="usage" aria-label="Usage: ${esc(who(a))} ${w.code} ${pct(w)}" style="--p:${(w.percent ?? 0) / 100}">` +
			'<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="gj-usebtn-track" cx="18" cy="18" r="14" pathLength="100"/><circle class="gj-usebtn-arc" cx="18" cy="18" r="14" pathLength="100"/></svg>' +
			`<b>${w.percent ?? '–'}</b></a>`
		);
	return `<a class="gj-iconbtn gj-usebtn" href="usage.html" data-go="usage" aria-label="Usage">${icon('gauge')}${hot ? `<i class="gj-chip-alert" data-level="${lv}"></i>` : ''}</a>`;
}
