// Usage (design 10), the pieces every page draws it with: the view (the app's UsageView, or the gallery's
// pictures of it), the helpers that read it, and the small displays that live elsewhere in the frame: the
// dock at the foot of a panel, the entry in the top bar with its popover, and the button at the foot of the
// workspace panel. No imports from lib.js, which draws the top bar with these.
//
// One shape everywhere: what the app's usage shelf derives (android core UsageShelf.kt) and sends as the
// shell bridge's `world.usage` (src/shell/bridge.ts `UsageView`). Every rule is applied there already: levels,
// pace, clock times, a window whose reset has passed. A page in the app draws the app's; the gallery draws the
// same messages from fixtures/bridge/shell, which the app's tests derive from the host's `usage` fixtures.
import { agentMark, icon } from './icons.js';
import { usage as LIVE_USAGE, link as LIVE_LINK } from '../../../../fixtures/bridge/shell/app.world.usage.json';
import { usage as TROUBLE_USAGE, link as TROUBLE_LINK } from '../../../../fixtures/bridge/shell/app.world.usage.trouble.json';
import { usage as OLD_USAGE, link as OLD_LINK } from '../../../../fixtures/bridge/shell/app.world.usage.old.json';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const MARK = { claude: 'claude-code', codex: 'codex' };
export const SHORT = { claude: 'Cl', codex: 'Co' };

// The view ----------------------------------------------------------------------------------------------------

/**
 * The gallery's pictures, each a `world` the app could send (its `usage` and `link`): live (13:02, read 13:01),
 * trouble (the same hour with an account at its limit, one near it, a login gone and a read that failed) and old
 * (the 13:01 picture drawn at 18:00 with no link: every 5h window has reset since, and a block has ended).
 */
const SCENES = {
	live: { usage: LIVE_USAGE, link: LIVE_LINK },
	trouble: { usage: TROUBLE_USAGE, link: TROUBLE_LINK },
	old: { usage: OLD_USAGE, link: OLD_LINK },
};
export const usageScene = (scene = 'live') => SCENES[scene] ?? SCENES.live;

/** The accounts a surface shows: `use` (running agents, or the host's default login) or `all`. Still a UsageView. */
export const accountsOf = (view, which = 'use') => (which === 'all' ? view : { ...view, accounts: view.accounts.filter((a) => a.inUse) });

/** The gallery's stand-in for `world.usage`: a picture's view, with the accounts `which` asks for. */
export const usageView = ({ scene = 'live', which = 'use' } = {}) => accountsOf(usageScene(scene).usage, which);

/** Whether there is anything to draw: the host offers usage and has sent at least one account. */
export const hasUsage = (view) => Boolean(view && view.accounts.length);

/** Drawn as old (the faint ink): no link to the host, or the newest figure is over two hours old. */
export const faded = (view, link = 'up') => view.age === 'old' || link !== 'up';

/** "read 13:01" with the host's name, or with no link the time and that there is none. */
export function readText(view, link = 'up', { from = false } = {}) {
	const when = view.readAt ? `read ${view.readAt}` : 'not read yet';
	if (link !== 'up') return `${when} · no link to ${view.host ?? 'the host'}`;
	return from && view.host ? `from ${view.host} · ${when}` : when;
}

// Helpers on the view -----------------------------------------------------------------------------------------

const RANK = ['unknown', 'ok', 'warn', 'critical', 'full'];
/** A level from a percent, for a made-up figure (the legend, the session's context); a window from the view has its own. */
export const level = (p) => (p === null || p === undefined ? 'unknown' : p >= 100 ? 'full' : p >= 90 ? 'critical' : p >= 75 ? 'warn' : 'ok');
const levelOf = (w) => w.level ?? level(w.percent);
const HOT = ['warn', 'critical', 'full'];
export const hot = (l) => HOT.includes(l);
/** A window's figure as text: the number, or – when it is unknown or its reset has passed. */
export const num = (w) => (w.percent === null || w.percent === undefined ? '–' : String(w.percent));
export const pct = (w) => (w.percent === null || w.percent === undefined ? '–' : `${w.percent} %`);
export const resetText = (w) => (w.rolled ? `reset ${w.rolled}` : w.resetShort ? `↻ ${w.resetShort}` : '');
/** The account's 5h and 7d, and the windows of its own (a model's, a feature's). */
export const mainOf = (a) => a.windows.filter((w) => !w.scoped);
export const scopedOf = (a) => a.windows.filter((w) => w.scoped);
export const mark = (acc) => `<span class="gj-use-mark" data-provider="${acc.provider}">${agentMark(MARK[acc.provider])}</span>`;
export const who = (acc) => `${SHORT[acc.provider]} ${acc.label}`;
/** What to say about an account that is not simply usable: its state note (blocked, a login gone, never read). */
export const stateText = (acc) => acc.notes.find((n) => n.kind === 'state')?.text ?? '';
/** What a failed read means, in words, with when it is tried again. */
export function failText(acc) {
	const f = acc.failing;
	if (!f) return '';
	const what = { login: 'the login has expired', 'rate-limited': 'the last read was rate limited', unsupported: 'this host cannot read it', unavailable: 'the last read failed' }[f.kind] ?? 'the last read failed';
	return `${what}${f.retryAt ? `; retry ${f.retryAt}` : ''}; the figures are the last good ones`;
}
/** A level as a coloured dot, for a line of text that has no room for a bar (and as the emoji Android text would use). */
export const dot = (l) => `<i class="gj-use-dot" data-level="${l}"></i>`;
export const EMOJI = { ok: '🟢', warn: '🟡', critical: '🔴', full: '⛔', unknown: '⚪' };

/** Tightest first: an account at its limit, then by the window closest to it; one with a login to fix last. */
export const rank = (a) => (a.state === 'blocked' ? 1000 : 0) + (a.state === 'relogin' ? -1 : (a.tight?.percent ?? -1));
/** The tightest window of each account, tightest first: what one line of text says. Accounts without windows are left out. */
export const headline = (view, n = 4) =>
	view.accounts
		.filter((a) => a.tight)
		.sort((x, y) => rank(y) - rank(x))
		.slice(0, n)
		.map((a) => ({ a, w: a.tight }));

/** This session's context, which the top bar's entry can carry too (the Claude app's way). Made up: not usage. */
export const CONTEXT = { percent: 38, used: '76k', of: '200k' };

/** One meter. `style`: bar, ring or pips (ten segments). The tick on a weekly window is where even use would be by now. */
export function meter(w, style = 'bar') {
	const l = levelOf(w);
	const p = w.percent ?? 0;
	const at = w.pace?.at;
	if (style === 'ring') {
		// The svg is turned a quarter back, so the arc and the pace tick both start at the top.
		const tick = at !== undefined ? `<line class="gj-use-ring-pace" x1="30.6" y1="18" x2="35.4" y2="18" style="--at:${at}"/>` : '';
		return `<span class="gj-use-ring" data-level="${l}" style="--p:${p / 100}"><svg viewBox="0 0 36 36" aria-hidden="true"><circle class="gj-use-ring-track" cx="18" cy="18" r="15"/><circle class="gj-use-ring-arc" cx="18" cy="18" r="15" pathLength="100"/>${tick}</svg><b>${num(w)}</b></span>`;
	}
	if (style === 'pips') {
		// Ten segments, the way a widget can draw a meter from boxes alone. The pace mark sits on the segment even use has reached.
		const on = w.percent ? Math.max(1, Math.floor(w.percent / 10)) : 0; // floored: only a full window lights all ten
		const mark = at !== undefined ? Math.min(9, Math.floor(at * 10)) : -1;
		return `<span class="gj-use-pips" data-level="${l}">${Array.from({ length: 10 }, (_, i) => `<i${i < on ? ' data-on' : ''}${i === mark ? ' data-pace' : ''}></i>`).join('')}</span>`;
	}
	const tick = at !== undefined ? `<i class="gj-use-pace" style="--at:${at}"></i>` : '';
	return `<span class="gj-use-bar" data-level="${l}" style="--p:${p / 100}"><i class="gj-use-fill"></i>${tick}</span>`;
}

// The dock: usage at the foot of a side panel ------------------------------------------------------------
// `look`: line (one line, every account as mark and percent), lines (one thin line per account) or open (the
// chosen layout, usageLayouts). A tap on the line opens it, the chevron folds it; the head opens the page.

/** The dock's head: the way to the page, when it was read, and the chevron that folds it. */
export function dockHead(view, link = 'up') {
	const old = faded(view, link);
	return (
		`<header class="gj-dock-head"><a class="gj-dock-title" href="usage.html" data-go="usage">${icon('gauge', 's')}Usage</a>` +
		`<small${old ? ' data-old' : ''}>${old ? icon('wifi-off', 'xs') : ''}${esc(readText(view, link))}</small>` +
		`<button class="gj-iconbtn" data-dock-fold aria-label="Fold">${icon('chevron-down', 'xs')}</button></header>`
	);
}

/** The folded dock, from `view` (the accounts it shows already chosen). */
export function usageDock(look, view, link = 'up') {
	const old = faded(view, link);
	if (look === 'line') {
		const parts = headline(view)
			.map(({ a, w }) => `<span class="gj-dock-part" data-level="${a.level}">${mark(a)}<b>${num(w)}</b></span>`)
			.join('');
		return `<div class="gj-dock" data-look="line"${old ? ' data-old' : ''}><button class="gj-dock-line" data-dock-open aria-label="Usage: open">${icon('gauge', 's')}${parts}<small>${old ? icon('wifi-off', 'xs') : ''}${esc(view.readAt ?? '')}</small>${icon('chevron-up', 'xs')}</button></div>`;
	}
	const rows = view.accounts
		.map((a) => {
			const w = a.tight;
			const st = stateText(a);
			const body = st || !w ? `<small class="gj-dock-st">${esc(st || 'No windows')}</small>` : `${meter(w)}<em>${esc(w.code)}</em><b>${pct(w)}</b>`;
			return `<div class="gj-dock-acc" data-level="${a.level}" data-dock-open>${mark(a)}<span class="gj-dock-name">${esc(a.label)}</span>${body}</div>`;
		})
		.join('');
	return `<div class="gj-dock" data-look="lines"${old ? ' data-old' : ''}>${dockHead(view, link)}${rows}</div>`;
}

// The top bar's entry ---------------------------------------------------------------------------------------
// `kind`: bars (one little bar per account in use, like a signal icon), ring (the tightest window), pct (its
// number), context (this session's context as a ring, the way the Claude app shows it; usage is one tap away).
// Held back in the app: a phone's bar has no room yet.

export function usageChip(kind, view = usageView()) {
	if (!kind || kind === 'off') return '';
	const top = headline(view, 3);
	const tight = top[0];
	const lv = tight ? tight.a.level : 'unknown';
	let inner;
	if (kind === 'bars') inner = `<span class="gj-chip-bars">${top.map(({ a, w }) => `<i data-level="${a.level}" style="--p:${Math.max(0.12, (w.percent ?? 0) / 100)}"></i>`).join('')}</span>`;
	else if (kind === 'ring') inner = tight ? meter(tight.w, 'ring') : icon('gauge');
	else if (kind === 'pct') inner = tight ? `${mark(tight.a)}<b data-level="${lv}">${num(tight.w)}</b>` : icon('gauge');
	else inner = `<span class="gj-chip-ctx">${meter({ percent: CONTEXT.percent }, 'ring')}${hot(lv) ? `<i class="gj-chip-alert" data-level="${lv}"></i>` : ''}</span>`;
	return `<button class="gj-usechip" data-chip="${kind}" aria-label="${kind === 'context' ? 'Context and usage' : 'Usage'}">${inner}</button>`;
}

/** What the entry opens: this session's context, then every account in use as one line, and the way to the page. */
export function usagePop({ context = true, view = usageView({ which: 'all' }) } = {}) {
	const inUse = view.accounts.filter((a) => a.inUse);
	const ctx = context && inUse[0]
		? `<div class="gj-upop-sec"><h4>This session</h4><div class="gj-dock-acc" data-level="ok"><span class="gj-dock-name">Context</span>${meter({ percent: CONTEXT.percent })}<em></em><b>${CONTEXT.percent} %</b></div><small class="gj-upop-sub">${CONTEXT.used} of ${CONTEXT.of} tokens · account ${esc(who(inUse[0]))}</small></div>`
		: '';
	const rows = inUse
		.filter((a) => a.tight)
		.map((a) => `<div class="gj-dock-acc" data-level="${a.level}">${mark(a)}<span class="gj-dock-name">${esc(a.label)}</span>${meter(a.tight)}<em>${esc(a.tight.code)}</em><b>${pct(a.tight)}</b></div>`)
		.join('');
	const more = view.total - inUse.length;
	return `<div class="gj-upop">${ctx}<div class="gj-upop-sec"><h4>Accounts in use</h4>${rows}<small class="gj-upop-sub">${esc(readText(view))}${more > 0 ? ` · ${more} more account${more === 1 ? '' : 's'}` : ''}</small></div><a class="gj-upop-go" href="usage.html" data-go="usage">Open usage ${icon('chevron-right', 'xs')}</a></div>`;
}

/**
 * The gauge at the foot of the workspace panel, beside the bell and Settings; it opens the usage page. With a
 * dock it is an icon with a dot when an account in use is at 75 % or more. Without one (`asMeter`) it is the
 * meter itself: an open ring filled to the tightest window of the accounts in use, its number inside. With no
 * usage at all it is the plain icon.
 */
export function usageButton(asMeter, view) {
	const plain = (dot = '') => `<a class="gj-iconbtn gj-usebtn" href="usage.html" data-go="usage" aria-label="Usage">${icon('gauge')}${dot}</a>`;
	if (!hasUsage(view)) return plain();
	const inUse = accountsOf(view, 'use');
	const top = headline(hasUsage(inUse) ? inUse : view, 1)[0];
	if (!top) return plain();
	const { a, w } = top;
	if (asMeter)
		return (
			`<a class="gj-iconbtn gj-usebtn" data-meter data-level="${a.level}" href="usage.html" data-go="usage" aria-label="Usage: ${esc(who(a))} ${esc(w.code)} ${pct(w)}" style="--p:${(w.percent ?? 0) / 100}">` +
			'<svg viewBox="0 0 36 36" aria-hidden="true"><circle class="gj-usebtn-track" cx="18" cy="18" r="14" pathLength="100"/><circle class="gj-usebtn-arc" cx="18" cy="18" r="14" pathLength="100"/></svg>' +
			`<b>${num(w)}</b></a>`
		);
	return plain(hot(a.level) ? `<i class="gj-chip-alert" data-level="${a.level}"></i>` : '');
}

/** The badge on an agent's row: only from 75 % (the account's tightest window), or until when it is blocked. */
export function usageBadge(a) {
	if (!a) return '';
	if (a.state === 'blocked') return `<span class="gj-use-badge" data-level="full">until ${esc(a.usableAt ?? '–')}</span>`;
	const w = a.tight;
	return w && hot(w.level) ? `<span class="gj-use-badge" data-level="${w.level}">${esc(w.code)} ${pct(w)}</span>` : '';
}

/** The badge of the account an agent's row names (`entry.account`), from the usage the world carries. */
export const badgeFor = (usage) => (entry) => usageBadge(entry.account ? usage?.accounts.find((a) => a.id === entry.account) : null);
