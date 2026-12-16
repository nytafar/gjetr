// What Android shows for us, as mock-ups: the notification an agent causes (needs you, error, done), and
// the permanent one of the background connection. The system draws these, not us: what we choose is the
// words, the order, the actions, the large icon and the colour, and that is what this page settles.
import { AGENTS } from './fixture.js';
import { icon } from './icons.js';
import { galleryBar, ringAvatar } from './lib.js';
import { cap, note } from './pages.js';

const find = (addr) => AGENTS.find((x) => x.addr === addr);

// The app's small icon: a shepherd's crook in one stroke. A stand-in until the app has its mark.
const APP = '<svg class="gj-note-app" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 21V8.5a4.5 4.5 0 0 1 9 0V10"/></svg>';

/**
 * One notification. `state`: tints the small icon (blocked, error, done, call, or none). `where`: what
 * stands after the app's name (machine · space). `agent`: its mark in its ring is the large icon.
 * `call`: the round Call CoS button, an icon, where the large icon would be (so it is there on one line too).
 * `actions`: [text, kind] where kind is '' | 'primary' | 'danger'. `reply`: the inline reply is open.
 */
export function notification({ state = '', where = '', time = '', title, text = '', agent = null, actions = [], reply = '', collapsed = false, call = false, attrs = '' }) {
	return (
		`<article class="gj-note" data-state="${state}"${collapsed ? ' data-collapsed' : ''}${attrs}>` +
		`<header class="gj-note-head">${APP}<span>Gjetr</span>${where ? `<span>${where}</span>` : ''}${time ? `<span>${time}</span>` : ''}${icon('chevron-down', 'xs')}</header>` +
		`<div class="gj-note-body"><div class="gj-note-text"><b>${title}</b>${text ? `<span>${text}</span>` : ''}</div>${agent ? `<span class="gj-note-large" data-ind="ring">${ringAvatar(agent)}</span>` : ''}${call ? `<button class="gj-note-call" aria-label="Call CoS">${icon('phone', 's')}</button>` : ''}</div>` +
		(reply ? `<div class="gj-note-reply"><span>${reply}</span><i class="gj-caret"></i>${icon('corner-down-left', 's')}</div>` : '') +
		(actions.length ? `<footer class="gj-note-actions">${actions.map(([t, kind = '']) => `<button${kind ? ` data-kind="${kind}"` : ''}>${t}</button>`).join('')}</footer>` : '') +
		'</article>'
	);
}

export const shade = (inner, attrs = '') => `<div class="gj-shade"${attrs}>${inner}</div>`;
const group = (inner) => `<div class="gj-note-group">${inner}</div>`;

const PERMISSION = { state: 'blocked', where: 'xl · gjetr-live', time: 'now', title: 'device proof WebView needs permission', text: 'Bash: adb install -r app-phone-debug.apk', agent: find('t12'), actions: [['Allow', 'primary'], ['Deny'], ['Open']] };
const QUESTION = { state: 'blocked', where: 'xl · kaupang', time: '6 m', title: 'fiken reconciliation asks', text: 'Which period should I reconcile?', agent: find('t31'), actions: [['Reply', 'primary'], ['Open']] };
const ERROR = { state: 'error', where: 'xl · kaupang', time: '18 m', title: 'attribute suite review stopped', text: 'API error 529: overloaded', agent: find('t34'), actions: [['Retry', 'primary'], ['Open']] };
const DONE = { state: 'done', where: 'xl · gjetr-live', time: '12 m', title: 'release alpha.6 is done', text: 'Published v0.3.0-alpha.6 with both APKs and the checksums.', agent: find('t3'), actions: [['Open'], ['Mark seen']] };
const STATUS = { where: 'Connected', title: '4 need you · 5 done · 6 working', text: 'xl and mac connected · vps unreachable', call: true, actions: [['Mute 1 h'], ['Disconnect']] };

export function notificationsPage(stage) {
	galleryBar('Notifications', []);
	stage.innerHTML =
		note('Android draws these; we choose the words, the order, the actions, the large icon and the colour. <b>The title says who and what in one line</b>, the text is what the agent itself said, and the large icon is the agent’s mark in its ring, the same as in the list. What is sent is set under Settings → Notifications.', true) +

		'<h2 class="gal-h">Needs you</h2>' +
		cap('permission · pops up over what you are doing', 'sound · Allow and Deny answer without opening the app') +
		shade(notification({ ...PERMISSION, attrs: ' data-headsup' }), ' data-over') +
		cap('question · Reply opens a field in the notification') +
		shade(notification(QUESTION) + notification({ ...QUESTION, time: '6 m', actions: [], reply: 'October, and flag anything over 5 000' })) +

		'<h2 class="gal-h">Error and done</h2>' +
		cap('error', 'sound · pops up') +
		shade(notification(ERROR)) +
		cap('done', 'silent: it waits in the shade and does not light the screen') +
		shade(notification(DONE)) +

		'<h2 class="gal-h">Together in the shade</h2>' +
		cap('newest need first, then errors, then done', 'one group, so one swipe clears what is done') +
		shade(
			group(
				notification({ ...PERMISSION, time: '1 m' }) +
					notification({ ...QUESTION, collapsed: true, actions: [] }) +
					notification({ ...ERROR, collapsed: true, actions: [] }) +
					notification({ state: 'done', where: '5 done', time: '4 m', title: 'release alpha.6, tokens: day theme and 3 more', collapsed: true }),
			) + notification({ ...STATUS, collapsed: true, where: 'Connected · 4 need you', title: '', actions: [] }),
		) +

		'<h2 class="gal-h">The permanent one</h2>' +
		note('Android requires a notification for a connection kept in the background. Ours earns its place: it is the status of every agent at a glance, and the shortest way to a call: the green phone calls CoS, also while the notification is one line. (An icon needs our own layout inside the system’s frame; the stock action row is text only.) It is silent and sits at the bottom, one line until opened.') +
		cap('one line, as it normally sits') +
		shade(notification({ ...STATUS, collapsed: true, where: 'Connected · 4 need you', title: '', actions: [] })) +
		cap('opened') +
		shade(notification(STATUS)) +
		cap('nothing waits') +
		shade(notification({ ...STATUS, title: 'All quiet · 6 working', text: 'xl and mac connected', call: true, actions: [['Mute 1 h'], ['Disconnect']] })) +
		cap('the link is down', 'nothing is lost: what happened meanwhile arrives when it is back') +
		shade(notification({ state: 'error', where: 'Reconnecting…', title: 'No link to xl', text: 'Last heard 2 m ago. Trying again in 8 s.', actions: [['Retry now', 'primary'], ['Disconnect']] })) +
		cap('muted for an hour', 'the bell, from here') +
		shade(notification({ where: 'Muted until 14:20', title: '4 need you · 5 done · 6 working', text: 'Nothing is sent until then', call: true, actions: [['Unmute'], ['Disconnect']] })) +
		cap('on a call', 'it becomes the call: Android’s own call style, green, with the time') +
		shade(notification({ state: 'call', where: 'On a call · 02:14', title: 'Chief of Staff', text: 'Three are waiting for you. The first is a permission in gjetr-live.', actions: [['Hang up', 'danger'], ['Mute'], ['Open']] })) +

		'<h2 class="gal-h">On the lock screen</h2>' +
		cap('Show all', 'Allow asks for the unlock, then answers') +
		shade(notification({ ...PERMISSION, time: '1 m' }), ' data-lock') +
		cap('Hide what it asks', 'who needs you, not what for') +
		shade(notification({ ...PERMISSION, time: '1 m', text: 'Unlock to see what it asks', actions: [['Open']] }), ' data-lock') +

		'<h2 class="gal-h">The kinds, as Android lists them</h2>' +
		'<dl class="gj-legend" data-wide>' +
		'<dt><i class="gj-set-dot" data-state="blocked"></i>Needs you</dt><dd>Permissions and questions. Sound, pops up, shows on the lock screen.</dd>' +
		'<dt><i class="gj-set-dot" data-state="error"></i>Errors</dt><dd>An agent stopped, or a machine became unreachable. Sound, pops up.</dd>' +
		'<dt><i class="gj-set-dot" data-state="done"></i>Done</dt><dd>An agent finished. Silent, in the shade only.</dd>' +
		'<dt><i class="gj-set-dot"></i>Connection</dt><dd>The permanent one. Silent, lowest, one line.</dd>' +
		'<dt><i class="gj-set-dot" data-state="call"></i>Call</dt><dd>The call in progress, and an incoming one.</dd>' +
		'</dl>' +
		note('Each is an Android notification channel, so sound, vibration and "pop on screen" can be changed per kind in the system’s own settings.');
}
