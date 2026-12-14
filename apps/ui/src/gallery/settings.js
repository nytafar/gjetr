// The settings page, and the page under it for what is sent as a notification. Everything here works in
// the gallery: theme, text size, indicator, density, top bar lines and the bell are kept, and the other
// pages follow them, as they will in the app.
import { AGENTS } from './fixture.js';
import { agentMark, icon } from './icons.js';
import { applyTheme, esc, galleryBar, pick, ringAvatar, row, setPick, toggleSwitch, useLive } from './lib.js';
import { startLive } from '../shell/live.ts';

/** In the phone app (`?embed=1&live=1`) the values are the app's, and the links go to the app (design 07, F3a). */
const isLive = new URLSearchParams(location.search).get('live') === '1';
let live = null;
/** The notification settings that are on or off; the app keeps them from F3b. */
const FLAGS = new Set(['permission', 'question', 'error', 'done', 'machineDown', 'workers', 'onScreen', 'inCall', 'quiet', 'quietNeeds', 'actions', 'background']);
/** The settings the app keeps; in the gallery some only live on this page (`local`). */
const APP_KEPT = new Set(['viewClaude', 'viewCodex', 'termFont', 'lock', ...FLAGS]);
const get = (name) => {
	if (!(isLive && APP_KEPT.has(name))) return local[name];
	if (name === 'termFont') return Number(pick(name, '11'));
	if (FLAGS.has(name)) return pick(name, 'off') === 'on';
	return pick(name, local[name]);
};
/** "Muted until 14:20" while Mute 1 h from the permanent notification runs (the app's), else null. */
const mutedUntil = () => {
	const until = live?.prefs?.muteUntil;
	return until && until > Date.now() ? new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : null;
};

const find = (addr) => AGENTS.find((x) => x.addr === addr);

// Settings the gallery does not keep between pages: they only have to look right and flip.
const local = {
	viewClaude: 'native', viewCodex: 'native', termFont: 12, background: true,
	permission: true, question: true, done: true, error: true, workers: false, onScreen: false, machineDown: true,
	inCall: true, quiet: false, quietNeeds: true, actions: true, lock: 'all',
};

const section = (title, body, foot = '') => `<h2 class="gj-set-h">${title}</h2><div class="gj-set-card">${body}</div>${foot ? `<p class="gj-set-foot">${foot}</p>` : ''}`;
/** A settings row: a name, maybe a line under it, and one control at the end. */
const item = (title, sub, control, attrs = '') =>
	`<div class="gj-set-row"${attrs}><span class="gj-set-text"><span class="gj-set-name">${title}</span>${sub ? `<span class="gj-set-sub">${sub}</span>` : ''}</span>${control}</div>`;
const seg = (name, options, value) =>
	`<div class="gj-seg" data-inline role="group">${options.map(([v, text, ico]) => `<button data-set="${name}" data-value="${v}" aria-pressed="${String(String(value) === String(v))}">${ico ? icon(ico, 's') : ''}${text}</button>`).join('')}</div>`;
const link = (title, sub, value, href = '') =>
	`<a class="gj-set-row" ${href ? `href="${href}"` : 'role="button"'}><span class="gj-set-text"><span class="gj-set-name">${title}</span>${sub ? `<span class="gj-set-sub">${sub}</span>` : ''}</span><span class="gj-set-value">${value}</span>${icon('chevron-right', 's')}</a>`;
const sw = (name, label) => toggleSwitch(name === 'notify' ? pick('notify', 'on') !== 'off' : get(name), label, name);
const head = (title, back) => `<header class="gj-set-head"><a class="gj-iconbtn" href="${back}" data-go="back" aria-label="Back">${icon('arrow-left')}</a><h1 class="gj-panel-title">${title}</h1></header>`;
const LINK_WORD = { up: 'connected', connecting: 'connecting…', down: 'not connected' };

const SCALES = ['85', '100', '115', '130', '150'];
const IND = [['ring', 'Ring'], ['dot', 'Dot'], ['edge', 'Edge'], ['tag', 'Tag']];
const sentSummary = () => {
	const on = [['permission', 'permissions'], ['question', 'questions'], ['error', 'errors'], ['done', 'done']].filter(([k]) => get(k)).map(([, t]) => t);
	return on.length === 4 ? 'Everything' : on.length ? on.join(', ') : 'Nothing';
};

/**
 * The page's end in the app: the notifications as the gallery draws them (F3b), the two preview switches
 * that decide which interface and which native view the app uses, and the connection rows, which open the
 * app's host page.
 */
function liveTail(notify) {
	const { data, prefs } = live;
	const cos = data.cos[0];
	const host = `${data.host ?? 'host'} · ${LINK_WORD[data.link] ?? data.link}`;
	const goRow = (title, sub, value) => link(title, sub, esc(value)).replace('role="button"', 'role="button" data-go="host"');
	const muted = mutedUntil();
	return (
		section(
			'Notifications',
			item('Notifications', muted ? `Muted until ${muted}` : notify ? 'On' : 'Off: nothing is sent', sw('notify', 'Notifications')) +
				link('What is sent', '', esc(sentSummary())).replace('role="button"', `role="button" data-subpage="notifications"${notify ? '' : ' data-off'}`) +
				item('Stay connected in the background', 'Keeps the link to the host when the app is closed, so notifications still arrive', sw('background', 'Stay connected in the background')),
			'The bell at the foot of the workspace panel is the first switch.',
		) +
		section(
			'Preview',
			item('Interface', 'The new frame, panels and settings, or the released one', seg('interface', [['new', 'New (preview)'], ['classic', 'Classic']], prefs.interface), ' data-stack') +
				item('Native view engine', 'An agent’s native view: the plugin’s in a web view, or the app’s own', seg('viewEngine', [['web', 'Web (preview)'], ['classic', 'Classic']], prefs.viewEngine), ' data-stack'),
		) +
		section('Connection', goRow('Host', 'Pairing, approvals, parking, the Claude hook, the watch, the assistant gesture, the terminal engine', host) + goRow('Voice', '', cos ? cos.name : 'No Chief of Staff') + link('About', '', esc(prefs.version)))
	);
}

function mainPage() {
	const ind = pick('ind', 'ring');
	const density = pick('density', 'roomy');
	const scale = pick('scale', '100');
	const notify = pick('notify', 'on') !== 'off';
	const sample = { ...find('t12'), name: 'device proof', msg: 'Bash: adb install' };
	return (
		head('Settings', 'workspace.html') +
		'<div class="gj-set-body">' +
		section(
			'Appearance',
			item('Theme', '', seg('theme', [['natt', 'Night', 'moon'], ['dag', 'Day', 'sun'], ['system', 'System', 'monitor']], pick('theme', 'natt')), ' data-stack') +
				item(
					'Text size',
					`${scale} %`,
					`<div class="gj-scale"><span style="font-size:12px">A</span><div class="gj-scale-track">${SCALES.map((s) => `<button data-set="scale" data-value="${s}" aria-pressed="${String(s === scale)}" aria-label="${s} %"><i></i></button>`).join('')}</div><span style="font-size:20px">A</span></div>`,
					' data-stack',
				) +
				item('Top bar', 'Where the call sits while you are on one', seg('lines', [['two', 'Two lines'], ['one', 'One line']], pick('lines', 'two')), ' data-stack'),
			'Motion follows the system: with animations removed, nothing here moves.',
		) +
		section(
			'Agent rows',
			'<div class="gj-set-row" data-stack><span class="gj-set-text"><span class="gj-set-name">State indicator</span></span>' +
				`<div class="gj-tiles">${IND.map(([v, text]) => `<button class="gj-tile" data-set="ind" data-value="${v}" aria-pressed="${String(v === ind)}" data-ind="${v}"><span class="gj-tile-demo">${ringAvatar(sample)}${v === 'tag' ? '<span class="gj-tag" style="display:inline-block;--state:var(--gj-blocked);--state-soft:var(--gj-blocked-soft)">Waiting</span>' : ''}</span>${text}</button>`).join('')}</div></div>` +
				item('Density', '', seg('density', [['roomy', 'Roomy'], ['tight', 'Compact']], density)) +
				`<div class="gj-set-preview" data-ind="${ind}" data-density="${density}">${row(find('t12'))}${row(find('t32'))}${row(find('t41'))}</div>`,
			'The list of agents. The workspace panel is always compact.',
		) +
		section(
			'Views',
			item(`<span class="gj-set-kind">${agentMark('claude-code')}Claude Code</span>`, '', seg('viewClaude', [['native', 'Native view'], ['terminal', 'Terminal']], get('viewClaude'))) +
				item(`<span class="gj-set-kind">${agentMark('codex')}Codex</span>`, '', seg('viewCodex', [['native', 'Native view'], ['terminal', 'Terminal']], get('viewCodex'))) +
				item('Keys on the rail', 'Match your keyboard’s columns. Narrower keys are also shorter', seg('railKeys', [['10', '10'], ['11', '11']], pick('railKeys', '11'))) +
				item(
					'Terminal font size',
					`<span class="gj-set-mono" style="font-size:${get('termFont')}px">~/code/gjetr-live $ npm run check</span>`,
					`<div class="gj-stepper"><button data-step="-1" aria-label="Smaller">${icon('minus', 's')}</button><b>${get('termFont')}</b><button data-step="1" aria-label="Larger">${icon('plus', 's')}</button></div>`,
				),
			'The view an agent opens in the first time. After that it opens in the view you left it in. A shell is always a terminal.',
		) +
		(isLive ? liveTail(notify) : section(
			'Notifications',
			item('Notifications', notify ? 'On' : 'Off: nothing is sent', sw('notify', 'Notifications')) +
				link('What is sent', '', esc(sentSummary()), 'settings.html?page=notifications').replace('class="gj-set-row"', `class="gj-set-row"${notify ? '' : ' data-off'}`) +
				item('Stay connected in the background', 'Keeps the link to the host when the app is closed, so notifications still arrive', sw('background', 'Stay connected in the background')),
			'The bell at the foot of the workspace panel is the first switch.',
		) +
		section('Connection', link('Host', '', 'xl · connected') + link('Voice', '', 'CoS · gpt-6.2-sol') + link('About', '', '0.3.0-alpha.6'))) +
		'</div>'
	);
}

const dot = (state) => `<i class="gj-set-dot" data-state="${state}"></i>`;

function notificationsPage() {
	const notify = pick('notify', 'on') !== 'off';
	const muted = mutedUntil();
	// In the app: Android may block notifications altogether; say so where it can be fixed.
	const blocked = isLive && live.prefs.canNotify === false
		? `<div class="gj-set-card">${link('Android blocks notifications', 'Nothing arrives until they are allowed for Gjetr', 'Allow').replace('role="button"', 'role="button" data-go="androidNotifications"')}</div>`
		: '';
	const goLink = (title, value, to) => link(title, '', value).replace('role="button"', `role="button" data-go="${to}"`);
	return (
		head('Notifications', 'settings.html') +
		`<div class="gj-set-body"${notify ? '' : ' data-muted'}>` +
		blocked +
		`<div class="gj-set-card" data-master>${item('All notifications', muted ? `Muted until ${muted}` : notify ? 'On' : 'Off: nothing below is sent', sw('notify', 'All notifications'))}</div>` +
		'<div class="gj-set-dim">' +
		section(
			'Send when',
			item(`${dot('blocked')}An agent needs permission`, 'Sound · pops up · Allow and Deny', sw('permission', 'An agent needs permission')) +
				item(`${dot('blocked')}An agent asks a question`, isLive ? 'Sound · pops up' : 'Sound · pops up · Reply', sw('question', 'An agent asks a question')) +
				item(`${dot('error')}An agent stops on an error`, 'Sound · pops up', sw('error', 'An agent stops on an error')) +
				item(`${dot('done')}An agent finishes`, 'Silent · waits in the shade', sw('done', 'An agent finishes')) +
				item(`${dot('error')}A machine becomes unreachable`, 'Sound · pops up', sw('machineDown', 'A machine becomes unreachable')),
			'How each kind sounds is Android’s to set, per kind.',
		) +
		section(
			'About which agents',
			item('Workers', 'Agents started by another agent. Off: their parent reports for them', sw('workers', 'Workers')) +
				item('The agent on screen', 'Off: nothing is sent for what you are looking at', sw('onScreen', 'The agent on screen')) +
				// Muted spaces is drawn, not built: the app has no list of spaces to mute yet (F3b).
				(isLive ? '' : link('Muted spaces', '', 'None')),
		) +
		section(
			'Hold back',
			item('During a call', 'CoS tells you instead of the phone buzzing', sw('inCall', 'During a call')) +
				item('Quiet hours', get('quiet') ? '23:00 – 07:00' : 'Off', sw('quiet', 'Quiet hours')) +
				item('Needs you gets through', 'Permissions and questions ignore quiet hours', sw('quietNeeds', 'Needs you gets through'), get('quiet') ? '' : ' data-off'),
		) +
		section(
			'On the phone',
			// In the app only Allow and Deny exist (a Codex command): the host cannot take a reply yet.
			item('Answer from the notification', isLive ? 'Allow and Deny without opening the app. Asks for unlock first' : 'Allow, Deny and Reply without opening the app. Asks for unlock first', sw('actions', 'Answer from the notification')) +
				item('On the lock screen', '', seg('lock', [['all', 'Show all'], ['hide', 'Hide what it asks']], get('lock')), ' data-stack') +
				goLink('Sound and vibration', 'Android settings', 'androidNotifications'),
		) +
		'</div>' +
		section(
			'When the app is closed',
			item('Stay connected in the background', 'Keeps the link to the host. Android shows a permanent notification for it: status, and Call CoS', sw('background', 'Stay connected in the background')) +
				goLink('Battery', isLive && live.prefs.battery === 'optimized' ? 'Optimised' : 'Unrestricted', 'battery').replace('class="gj-set-row"', `class="gj-set-row"${get('background') ? '' : ' data-off'}`),
			'Without it, notifications arrive only while the app is open or you are on a call.',
		) +
		'</div>'
	);
}

export function settingsPage(stage) {
	let redraw = null;
	const draw = () => {
		applyTheme();
		const body = stage.querySelector('.gj-set-body');
		const scroll = body ? document.scrollingElement.scrollTop : 0;
		stage.innerHTML = `<section class="gj-set">${pick('page', 'main') === 'notifications' ? notificationsPage() : mainPage()}</section>`;
		document.scrollingElement.scrollTop = scroll;
	};
	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-set], [data-switch], [data-step]');
		if (!t) return;
		if (t.dataset.step && isLive) setPick('termFont', String(Math.max(9, Math.min(18, get('termFont') + Number(t.dataset.step)))));
		else if (t.dataset.step) local.termFont = Math.max(9, Math.min(18, local.termFont + Number(t.dataset.step)));
		else if (t.dataset.switch === 'notify') setPick('notify', pick('notify', 'on') === 'off' ? 'on' : 'off');
		else if (t.dataset.switch && isLive && FLAGS.has(t.dataset.switch)) setPick(t.dataset.switch, get(t.dataset.switch) ? 'off' : 'on');
		else if (t.dataset.switch) local[t.dataset.switch] = !local[t.dataset.switch];
		else if (t.dataset.set in local && !(isLive && APP_KEPT.has(t.dataset.set))) local[t.dataset.set] = t.dataset.value;
		else setPick(t.dataset.set, t.dataset.value);
		redraw?.();
		draw();
	});
	if (isLive) {
		live = startLive(() => {
			if (!live.data || !live.prefs) return;
			document.getElementById('gal')?.remove();
			draw();
			document.documentElement.dataset.ready = '1';
		});
		if (!live) return;
		useLive(live);
		stage.addEventListener(
			'click',
			(e) => {
				const t = e.target.closest('[data-go], [data-subpage]');
				if (!t) return;
				e.preventDefault();
				e.stopPropagation();
				// The notifications page is this page's own: in and back out without the app.
				const sub = pick('page', 'main') === 'notifications';
				if (t.dataset.subpage) setPick('page', t.dataset.subpage);
				else if (t.dataset.go === 'back' && sub) setPick('page', 'main');
				else return live.post({ v: 1, t: 'go', to: t.dataset.go });
				document.scrollingElement.scrollTop = 0;
				draw();
			},
			true,
		);
		return;
	}
	redraw = galleryBar('Settings', [{ name: 'page', label: 'page', options: [['main', 'settings'], ['notifications', 'notifications']], value: () => pick('page', 'main') }], draw);
	if (pick('quiet', '')) local.quiet = true;
	draw();
}
