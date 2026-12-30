// The settings page, and the page under it for what is sent as a notification. Everything here works in
// the gallery: theme, text size, indicator, density, top bar lines and the bell are kept, and the other
// pages follow them, as they will in the app.
//
// Two tiers (#10): the sections are listed, and one is shown at a time. The page lays itself out by its own
// width (a container query in ui.css), never the window's: from 600 px the list and the section sit side by
// side; narrower it is stacked, the list first and one section over it, and Back returns to the list. The
// page asks the stylesheet which it is (`--gj-tiers`), so the threshold lives in one place. In the app it
// says how deep the reader is (`depth`), so Android's Back steps out of a section before it leaves the page.
// `?section=<id>` opens a section, `?layout=column` draws every section in one column (the mock-up's
// alternatives).
import { AGENTS, FOCUSED } from './fixture.js';
import { agentMark, icon } from './icons.js';
import { applyTheme, esc, galleryBar, pick, ringAvatar, row, setPick, toggleSwitch, topBar, useLive } from './lib.js';
import { DEFAULT_THEME, THEMES } from '../../../../packages/theme/src/themes.ts';
import { derive } from '../../../../packages/theme/src/derive.ts';
import { cssVars } from '../../../../packages/theme/src/emit.ts';
import { AXES, axisOfSetting, settingValues } from '../../../../packages/theme/src/axes.ts';
import { FONT_CHOICES, FONT_DEFAULTS, fontFamily } from '../../../../packages/theme/src/fonts.ts';
import { keepFocus, pageKeys } from './keys.js';
import { confirmSheet } from './sheets.js';
import { liveRows, startLive } from '../shell/live.ts';
import { hasUsage, usageButton, usageScene } from './usageKit.js';
import { usageDockFrom } from './usageLayouts.js';
import { USAGE_GROUPS, USAGE_PREFS, usagePrefs } from './usagePrefs.js';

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
/** One of the main page's sections, as the two tiers list it: its id, title, icon and a line of what is in it. */
const tier = (id, title, ico, sum, body, foot = '') => ({ id, title, ico, sum, html: section(title, body, foot) });
/** A settings row: a name, maybe a line under it, and one control at the end. */
const item = (title, sub, control, attrs = '') =>
	`<div class="gj-set-row"${attrs}><span class="gj-set-text"><span class="gj-set-name">${title}</span>${sub ? `<span class="gj-set-sub">${sub}</span>` : ''}</span>${control}</div>`;
const seg = (name, options, value) =>
	`<div class="gj-seg" data-inline role="group">${options.map(([v, text, ico]) => `<button data-set="${name}" data-value="${v}" aria-pressed="${String(String(value) === String(v))}">${ico ? icon(ico, 's') : ''}${text}</button>`).join('')}</div>`;
/** An axis's value as the settings say it: its own word, but for these. */
const axisWord = (value) => ({ ink: 'E-ink', follow: 'Density’s' })[value] ?? value[0].toUpperCase() + value.slice(1);
/** The setting that decides an axis: auto where it has one, and its values. */
const axisSeg = (axis) => seg(axis.setting, settingValues(axis).map((v) => [v, axisWord(v)]), pick(axis.setting, axis.auto ? 'auto' : axis.default));
const autoText = ({ auto }) => desk() ? 'Auto: as this computer has it' : `Auto: ${axisWord(auto.phone)} on a phone, ${axisWord(auto.tablet)} on a tablet`;
const link = (title, sub, value, href = '') =>
	`<a class="gj-set-row" ${href ? `href="${href}"` : 'role="button"'}><span class="gj-set-text"><span class="gj-set-name">${title}</span>${sub ? `<span class="gj-set-sub">${sub}</span>` : ''}</span><span class="gj-set-value">${value}</span>${icon('chevron-right', 's')}</a>`;
/** On a computer (the Mac and Linux apps): what only a phone or a tablet has is left out, and nothing is Android's. */
const desk = () => isLive && document.documentElement.dataset.platform === 'mac';
/** Whether the app acts on this setting: one it leaves out of its settings is not offered (keepAwake, the gate's rules). */
const offered = (name) => !isLive || app()[name] !== undefined;
const sw = (name, label) => toggleSwitch(name === 'notify' ? pick('notify', 'on') !== 'off' : APP_SWITCH.has(name) ? app()[name] : get(name), label, name);
const backLink = (href) => `<a class="gj-iconbtn" href="${href}" data-go="back" aria-label="Back">${icon('arrow-left')}</a>`;
const LINK_WORD = { up: 'connected', connecting: 'connecting…', down: 'not connected' };

const SCALES = ['85', '100', '115', '130', '150'];
const IND = [['ring', 'Ring'], ['dot', 'Dot'], ['edge', 'Edge'], ['tag', 'Tag']];
const sentSummary = () => {
	const on = [['permission', 'permissions'], ['question', 'questions'], ['error', 'errors'], ['done', 'done']].filter(([k]) => get(k)).map(([, t]) => t);
	return on.length === 4 ? 'Everything' : on.length ? on.join(', ') : 'Nothing';
};

/**
 * The page's end in the app: the notifications as the gallery draws them (F3b), then calls and the
 * connection (callsTier, connectionTier).
 */
function liveTail(notify) {
	const muted = mutedUntil();
	const state = muted ? `Muted until ${muted}` : notify ? 'On' : 'Off: nothing is sent';
	return [
		tier(
			'notifications',
			'Notifications',
			'bell',
			muted ? `Muted until ${muted}` : notify ? `On · ${sentSummary()}` : 'Off',
			item('Notifications', state, sw('notify', 'Notifications')) +
				link('What is sent', '', esc(sentSummary())).replace('role="button"', `role="button" data-subpage="notifications"${notify ? '' : ' data-off'}`) +
				item(desk() ? 'Go on in the background' : 'Stay connected in the background', desk() ? 'Stays connected without its window, so notifications still arrive' : 'Keeps the link to the host when the app is closed, so notifications still arrive', sw('background', 'Stay connected in the background')),
			'The bell at the foot of the workspace panel is the first switch.',
		),
		callsTier(),
		connectionTier(),
	];
}

// Calls and the connection: what the old native settings screen held. Hold music, the assistant gesture and the
// terminal engine are the app's; whether to require a tap and when to park are the host's, asked of it through
// the app (`host.setting`), and so is Claude's hook on each machine (`claude.hook`). In the gallery they are a
// sample that flips.

/** The gallery's stand-in for what the app sends. */
const SAMPLE = {
	holdMusic: true,
	holdMusicWorking: true,
	holdStream: 'https://stream.audiobookmanager.com/listen/lofi/radio.mp3',
	holdStreams: [
		{ name: 'ABM Lofi', url: 'https://stream.audiobookmanager.com/listen/lofi/radio.mp3' },
		{ name: 'Nightride Chillsynth', url: 'https://stream.nightride.fm/chillsynth.mp3' },
		{ name: 'Ambient Sleeping Pill', url: 'https://radio.stereoscenic.com/asp-h' },
	],
	assist: 'callCos',
	assistant: true,
	terminalEngine: 'ghostty',
	keepAwake: 'charging',
	requireTap: false,
	parkAfter: 15,
	live: { cos: 'fused', codex: 'stock-music', claude: 'mediated' },
	liveOptions: { cos: ['fused', 'stock', 'stock-music', 'stock-bare'], codex: ['fused', 'stock', 'stock-music', 'stock-bare', 'mediated'], claude: ['mediated'] },
	hostVersion: '0.3.0-alpha.6',
	version: '0.3.0-alpha.6',
};
/** The app's values of these, or the gallery's sample. */
const app = () => (isLive ? live.prefs : SAMPLE);
/** The choices here the page sets (`set`); the host's two go as a request instead. */
const APP_SET = new Set(['holdStream', 'callMic', 'callSpeaker', 'assist', 'terminalEngine', 'keepAwake']);
const APP_SWITCH = new Set(['holdMusic', 'holdMusicWorking', 'callWake']);
/** A request for the host's settings on its way, and what went wrong with the last. */
const hostAsk = { busy: false, error: '' };
/** Claude's hook by machine: the host's answer, `{ checking }`, `{ installing }` or `{ error }`. */
const hooks = new Map();
const failed = (e) => (e && typeof e.message === 'string' && e.message ? e.message : String(e));

const PARK = [0, 10, 15, 30, 60];

/**
 * Dictation's language (design 12): the session page's voice input reads it from this key (the plugin's
 * `CLAUDE_LANGUAGE_KEY`; both pages share the app's origin). Auto: Claude finds it, and languages can be mixed.
 * The codes are the plugin's `CLAUDE_LANGUAGES`, the ones Claude Code's dictation knows.
 */
const DICTATION_LANGUAGE_KEY = 'gjetr-voice-claude-language';
const DICTATION_LANGUAGES = [
	['auto', 'Auto (finds it, and you can mix)'],
	['no', 'Norwegian'], ['en', 'English'], ['sv', 'Swedish'], ['da', 'Danish'], ['de', 'German'], ['nl', 'Dutch'], ['fr', 'French'],
	['es', 'Spanish'], ['it', 'Italian'], ['pt', 'Portuguese'], ['pl', 'Polish'], ['cs', 'Czech'], ['uk', 'Ukrainian'], ['ru', 'Russian'],
	['el', 'Greek'], ['tr', 'Turkish'], ['hi', 'Hindi'], ['id', 'Indonesian'], ['ja', 'Japanese'], ['ko', 'Korean'],
];
const dictationLanguage = () => {
	const v = localStorage.getItem(DICTATION_LANGUAGE_KEY);
	return DICTATION_LANGUAGES.some(([code]) => code === v) ? v : 'auto';
};
/** Read aloud: the voice (the host's read-aloud profiles, as the session page last saw them) and when it reads by itself. */
const AUTO_READ_KEY = 'gj-auto-read';
const ACTIVE_TTS_KEY = 'gjetr-speech-active-tts';
const autoReadMode = () => (['open', 'all'].includes(localStorage.getItem(AUTO_READ_KEY)) ? localStorage.getItem(AUTO_READ_KEY) : 'off');
const profilesIn = (key) => {
	try {
		const v = JSON.parse(localStorage.getItem(key) ?? '[]');
		return Array.isArray(v) ? v.filter((p) => p && typeof p.id === 'string') : [];
	} catch {
		return [];
	}
};
const speakers = () => profilesIn('gj-tts-profiles');
/** The mic's profile (the plugin's `gjetr-voice-active`): none set is Claude on the host; `off` hides the mic. */
const ACTIVE_STT_KEY = 'gjetr-voice-active';
const dictationSelect2 = () => {
	const on = localStorage.getItem(ACTIVE_STT_KEY) ?? '';
	const rows = [['', 'Claude on the host'], ...profilesIn('gj-stt-profiles').map((p) => [p.id, p.label ?? p.id]), ['off', 'Off (no mic)']];
	return `<select class="gj-set-input gj-set-select" data-stt-profile aria-label="Dictation with">${rows.map(([id, label]) => `<option value="${esc(id)}"${id === on || (id === '' && on === 'gjetr-claude') ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
};
const speakerSelect = () => {
	const list = speakers();
	const on = localStorage.getItem(ACTIVE_TTS_KEY) ?? '';
	return `<select class="gj-set-input gj-set-select" data-tts-voice aria-label="Read-aloud voice">${list.map((p) => `<option value="${esc(p.id)}"${p.id === on ? ' selected' : ''}>${esc(p.label ?? p.id)}</option>`).join('')}</select>`;
};
/** The native view's prompt queue (`native/live.ts` `NATIVE_QUEUE_KEY`): on unless set off. */
const NATIVE_QUEUE_KEY = 'gj-native-queue';
const nativeQueueOn = () => localStorage.getItem(NATIVE_QUEUE_KEY) !== 'off';
/** Whether the native view's empty prompt box folds (`native/live.ts` `FOLD_BOX_KEY`): on unless set off. */
const FOLD_BOX_KEY = 'gj-fold-box';
const foldBoxOn = () => localStorage.getItem(FOLD_BOX_KEY) !== 'off';
const AUTO_READ_WORDS = { off: 'Off', open: 'The agent on screen', all: 'All agents' };
function voiceTier() {
	const list = speakers();
	return tier(
		'voice',
		'Voice',
		'mic',
		`Dictation ${dictationLanguage() === 'auto' ? 'auto' : DICTATION_LANGUAGES.find(([c]) => c === dictationLanguage())?.[1] ?? ''} · read aloud ${AUTO_READ_WORDS[autoReadMode()].toLowerCase()}`,
		item('Dictation with', 'What writes what you say to the mic in the prompt box. A long press on the mic chooses too', dictationSelect2(), ' data-stack') +
			item('Dictation language', 'For Claude on the host', dictationSelect(), ' data-stack') +
			(list.length
				? item('Read-aloud voice', 'The play button under each answer reads with it', speakerSelect(), ' data-stack')
				: item('Read-aloud voice', 'None yet: the host has no read-aloud service set up, or no session has been opened since', '')) +
			item('Read answers aloud', 'When an answer is finished', seg('autoRead', [['off', 'Off'], ['open', 'Agent on screen'], ['all', 'All agents']], autoReadMode()), ' data-stack'),
		'The voices and their keys are set up on the host.',
	);
}
const dictationSelect = () =>
	`<select class="gj-set-input gj-set-select" data-dictation-language aria-label="Dictation language">${DICTATION_LANGUAGES.map(([code, name]) => `<option value="${code}"${code === dictationLanguage() ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>`;
const REQUIRE_TAP_HELP =
	'When on, only a tap on the phone or the watch can approve. CoS, the voice and the local clients on the machine cannot. It stops mistakes, not a CoS that wants around it: CoS runs with full access as the same user. A real boundary needs a sandboxed CoS.';
const PARK_HELP =
	'When something is working for you and nobody has spoken for this long, the phone lets go of the voice and waits. The call stays. It comes back when the answer is ready, when you tap the call, or when you start talking.';
const LIVE_HELP = 'Applies from the next call.';
const HOLD_HELP = 'Plays in the earpiece or on Bluetooth while the call is on hold or parked, never on the speaker. The call screen turns it on and off too.';
const HOOK_HELP = 'The native view for Claude needs the session hook on the machine. It is the same one Gjetr Obsidian uses.';
const HOOK_CONFIRM =
	'The host adds a SessionStart hook to Claude’s settings on the machine. The hook tags the terminal with the session so the phone can show it. It sends nothing off the machine.';

/** Whether the host can be asked now: the link is up and nothing else is on its way. */
const hostUp = () => !isLive || live.data?.link === 'up';

function callsTier() {
	const p = app();
	const tap = p.requireTap;
	const tapSwitch = toggleSwitch(tap === true, 'Require a tap to approve', 'requireTap').replace('<button', tap === null || hostAsk.busy || !hostUp() ? '<button disabled' : '<button');
	const parkOptions = [...new Set([...PARK, ...(p.parkAfter === null ? [] : [p.parkAfter])])].sort((x, y) => x - y).map((v) => [String(v), v === 0 ? 'Off' : `${v} s`]);
	const own = !p.holdStreams.some((x) => x.url === p.holdStream);
	const stream = (name, url) =>
		`<a class="gj-set-row" role="button" data-set="holdStream" data-value="${esc(url)}" aria-pressed="${String(url === p.holdStream)}"><span class="gj-set-text"><span class="gj-set-name">${esc(name)}</span></span>${url === p.holdStream ? icon('check', 's') : ''}</a>`;
	const music =
		item('Play music while the line waits', '', sw('holdMusic', 'Play music while the line waits')) +
		(p.holdMusic ? item('Also while the agent works', 'Starts after a few quiet seconds, stops when anyone speaks', sw('holdMusicWorking', 'Also while the agent works')) : '') +
		p.holdStreams.map((x) => stream(x.name, x.url)).join('') +
		item(
			'My own stream',
			own ? esc(p.holdStream) : 'An MP3 or AAC address',
			`<div class="gj-seg" data-inline role="group"><button data-stream-use aria-pressed="${String(own)}">Use</button></div>`,
		) +
		`<div class="gj-set-row"><input class="gj-set-input" data-keep="stream" type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://…" aria-label="Stream address" value="${own ? esc(p.holdStream) : ''}"></div>`;
	const role = isLive ? p.assistant : SAMPLE.assistant;
	// The host's live provider per kind of line, by the names it gives them; a kind with one is shown, not offered.
	const lives = liveRows(p);
	const hostLocked = hostAsk.busy || !hostUp();
	// A menu, not a segmented row: the host may offer several long names, and more later.
	const liveRow = (r) =>
		item(
			r.label,
			'',
			r.fixed
				? `<span class="gj-set-value">${esc(r.value)}</span>`
				: `<select class="gj-set-input gj-set-select" data-live-kind="${esc(r.kind)}" aria-label="${esc(r.label)} live provider"${hostLocked ? ' disabled' : ''}>${r.options.map((o) => `<option value="${esc(o)}"${o === r.value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`,
			r.fixed ? '' : ' data-stack',
		);
	// Only an app that can pick sends them (Linux). One that is gone stays shown: the call uses the system's meanwhile.
	const deviceRow = (name, label, all = []) => {
		const on = p[name];
		const names = on && !all.includes(on) ? [...all, on] : all;
		return item(
			label,
			'',
			`<select class="gj-set-input gj-set-select" data-device="${name}" aria-label="${label} for calls"><option value="">The system’s</option>${names.map((n) => `<option value="${esc(n)}"${n === on ? ' selected' : ''}>${esc(n)}${all.includes(n) ? '' : ' (not here now)'}</option>`).join('')}</select>`,
			' data-stack',
		);
	};
	const sound = p.callMic === undefined ? '' : section('Sound', deviceRow('callMic', 'Microphone', p.callDevices?.mics) + deviceRow('callSpeaker', 'Speaker', p.callDevices?.speakers), 'For calls. Dictation and reading aloud use the system’s.');
	const wake =
		p.callWake === undefined || p.parkAfter === 0
			? ''
			: item('Talk to bring it back', 'The microphone stays on while the call is parked. What it hears stays on this machine until you talk', sw('callWake', 'Talk to bring a parked call back'));
	const html =
		sound +
		(lives ? section('Live provider', lives.map(liveRow).join(''), LIVE_HELP) : '') +
		section(
			'Approvals',
			item('Require a tap to approve', tap === null ? 'The host has not said what this is set to yet' : '', tapSwitch),
			REQUIRE_TAP_HELP,
		) +
		(p.parkAfter === null
			? ''
			: section('The call', item('Park the call after', '', seg('parkAfter', parkOptions, String(p.parkAfter)).replace(/<button /g, hostAsk.busy || !hostUp() ? '<button disabled ' : '<button '), ' data-stack') + wake, PARK_HELP)) +
		(hostAsk.error ? `<p class="gj-set-foot" role="status">${esc(hostAsk.error)}</p>` : '') +
		section('Hold music', music, desk() ? 'Plays while the call is on hold or parked.' : HOLD_HELP) +
		(desk() ? '' : section(
			'Assistant gesture',
			item('The gesture', '', seg('assist', [['callCos', 'Call Chief of Staff'], ['openApp', 'Open the app']], p.assist), ' data-stack') +
				link('Digital assistant', role ? 'Gjetr is the digital assistant' : 'Gjetr is not the digital assistant: the gesture does not reach it', 'Choose').replace('role="button"', 'role="button" data-go="assistant"'),
		));
	const sum = [tap ? 'Tap to approve' : null, p.parkAfter ? `park after ${p.parkAfter} s` : null, p.holdMusic ? 'hold music' : 'no hold music'].filter(Boolean).join(' · ');
	return { id: 'calls', title: 'Calls', ico: 'phone', sum: sum.charAt(0).toUpperCase() + sum.slice(1), html };
}

const HOOK_WORDS = {
	installed: () => 'Installed. Applies to Claude sessions started from now on.',
	outdated: () => 'An older hook is installed.',
	missing: () => 'Not installed.',
	refused: (h) => `Can’t be changed safely: ${h.why ?? h.settingsPath ?? ''}`,
	unavailable: (h) => `Not available here. ${h.why ?? ''}`,
};
/** The machines the hook is per: the app's, or the gallery's. */
const hookMachines = () => (isLive ? (live.data?.machines ?? []).map((m) => m.name) : ['xl', 'studio']);

function connectionTier() {
	const p = app();
	const host = isLive ? `${live.data.host ?? 'host'} · ${LINK_WORD[live.data.link] ?? live.data.link}` : 'xl · connected';
	const machines = hookMachines();
	const hookRow = (m) => {
		const h = hooks.get(m) ?? {};
		const line = h.error ? `Not answered: ${h.error}` : h.checking ? 'Checking…' : h.installing ? 'Installing…' : h.state ? HOOK_WORDS[h.state]?.(h) ?? h.state : '';
		const can = (h.state === 'missing' || h.state === 'outdated' || h.error) && !h.installing && hostUp();
		const button = can ? `<div class="gj-seg" data-inline role="group"><button data-hook="${esc(m)}">Install</button></div>` : '';
		return item(esc(m), esc(line), button);
	};
	const html =
		section(
			'Host',
			link('Host', 'Pair again, or disconnect', esc(host)).replace('role="button"', 'role="button" data-go="pair"') +
				(desk() ? '' : link('Watch', 'Send the watch its endpoint', '').replace('role="button"', 'role="button" data-go="watch"')),
		) +
		section('Claude hook', machines.length ? machines.map(hookRow).join('') : item('No machines yet', 'The host has not sent its machines', ''), HOOK_HELP) +
		section('About', item('Gjetr', '', `<span class="gj-set-value">${esc(p.version)}</span>`) + (p.hostVersion ? item('Host', '', `<span class="gj-set-value">${esc(p.hostVersion)}</span>`) : ''));
	return { id: 'connection', title: 'Connection', ico: 'link', sum: host, html };
}

/** Claude's hook, checked once a page on each machine the Connection section lists. */
function checkHooks(redraw) {
	if (!hostUp()) return;
	for (const m of hookMachines()) {
		if (hooks.has(m)) continue;
		if (!isLive) {
			hooks.set(m, { machine: m, state: m === 'xl' ? 'installed' : 'missing' });
			continue;
		}
		hooks.set(m, { checking: true });
		live
			.request({ t: 'claude.hook', machine: m, action: 'check' })
			.then((h) => hooks.set(m, h), (e) => hooks.set(m, { error: failed(e) }))
			.finally(redraw);
	}
}

/**
 * Usage (design 10): its own section, drawn from the one list of usage choices (usagePrefs), grouped as
 * logical choices (what and where) and visual settings (look), under a preview of what the choices make: the dock or the gauge at the foot
 * of a panel. A new choice is a line in usagePrefs, not a change here. In the app the preview is the app's
 * usage, and two choices are left out: the top bar's (held back) and the widget's layout (each widget's own).
 */
const NOT_IN_APP = new Set(['usageBar', 'usageWidgetLayout']);
function usageTier() {
	const p = usagePrefs(pick);
	const { usage, link: wire } = isLive ? { usage: live.data.usage, link: live.data.link ?? 'up' } : usageScene();
	const shown = USAGE_PREFS.filter((x) => !(isLive && NOT_IN_APP.has(x.id)) && !(desk() && x.id === 'usageNote'));
	const count = hasUsage(usage) ? `${usage.accounts.length} account${usage.accounts.length === 1 ? '' : 's'}` : 'None yet';
	const name = (id) => {
		const pref = USAGE_PREFS.find((x) => x.id === id);
		return pref.options.find(([v]) => v === p[id])?.[1] ?? '';
	};
	const sum = `${p.usageDock === 'off' ? 'Gauge only' : `${name('usageDock')} in ${name('usageSide')}`} · ${name('usageDockLayout')} · ${name('meter')} · ${name('usageDensity')}`;
	const preview =
		'<div class="gj-set-usage-preview">' +
		usageDockFrom(p, { usage, link: wire }) +
		`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent aria-label="New agent">${icon('plus', 's')}<span>New agent</span></button>${usageButton(p.usageDock === 'off', usage)}` +
		`<span class="gj-iconbtn">${icon('bell')}</span><span class="gj-iconbtn">${icon('settings')}</span></footer></div>`;
	const groups = USAGE_GROUPS.map(([g, title, foot]) =>
		section(
			title,
			shown.filter((x) => x.group === g)
				.map((x) => item(x.title, x.sub ?? '', seg(x.id, x.options, p[x.id]), ' data-stack'))
				.join(''),
			foot,
		),
	).join('');
	return {
		id: 'usage',
		title: 'Usage',
		ico: 'gauge',
		sum,
		html: `<h2 class="gj-set-h">Preview</h2>${preview}${groups}<div class="gj-set-card">${link('Every account', 'The usage page', count, 'usage.html').replace('class="gj-set-row"', 'class="gj-set-row" data-go="usage"')}</div>`,
	};
}

/**
 * In the gallery the theme is the bar's choices (lib.js `applyTheme`: `theme` as day and night, `skin`, `oled`
 * and the axes): a choice here sets those too, so the page shows it. In the app the app resolves them.
 */
function toGallery(name, value) {
	if (isLive) return;
	// The gallery wears one theme (`skin`): the one picked for the mode it shows.
	const skinOf = (mode) => {
		const id = pick(mode === 'light' ? 'lightTheme' : 'darkTheme', DEFAULT_THEME);
		return THEMES.find((t) => t.id === id)?.[mode] ? id : DEFAULT_THEME;
	};
	if (name === 'appearance') {
		setPick('theme', { auto: 'system', light: 'dag', dark: 'natt' }[value] ?? 'natt');
		setPick('skin', skinOf(shownMode()));
		return void applyTheme();
	}
	if (name === 'lightTheme' || name === 'darkTheme') {
		setPick('skin', skinOf(shownMode()));
		return void applyTheme();
	}
	const axis = axisOfSetting(name);
	if (name === 'oledBlack') setPick('oled', value === 'on' ? '1' : '0');
	// Auto is a phone's here.
	else if (axis) setPick(axis.name, axis.auto && value === 'auto' ? axis.auto.phone : value);
	else return;
	applyTheme();
}

/**
 * The themes the pickers offer (ADR-0016): those in packages/theme, and the host's once it has sent one (in the
 * app). Each with the modes it has: a picker lists only the themes with its mode.
 */
function themeChoices() {
	const host = isLive ? live?.prefs?.hostTheme : null;
	return [
		...THEMES.map((t) => ({ id: t.id, name: t.name, light: !!t.light, dark: !!t.dark, credit: t.credit })),
		...(host ? [{ id: host.id, name: `Current Omarchy theme (${host.name})`, short: host.name, light: host.light, dark: host.dark, credit: '', css: host.css }] : []),
	];
}

// The appearance section's preview (design 13): a canvas of the app's own parts in what is set, and each theme
// as a small screen. Both take a theme's colours as custom properties on themselves, so each shows its own
// theme whatever the page around it wears.

/** The mode the app shows: the app's own answer, or in the gallery the appearance setting (Auto as the device says). */
function shownMode() {
	if (isLive) return live?.prefs?.mode === 'light' ? 'light' : 'dark';
	const a = pick('appearance', 'dark');
	return a === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : a === 'light' ? 'light' : 'dark';
}

const DECLARATION = /^--gj-[a-z0-9-]+: [#a-zA-Z0-9(),.% -]+;$/;
/** The host theme's custom properties for a mode, out of the sheet the app built: only lines that are one. */
function hostVars(css, mode, oled) {
	for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		if (m[1].includes(`[data-mode='${mode}']`) && m[1].includes('[data-oled]') === oled) return m[2].split('\n').map((l) => l.trim()).filter((l) => DECLARATION.test(l)).join('');
	}
	return '';
}
const themeVars = new Map();
/** A theme's colours in a mode as an inline style. */
function varsOf(t, mode, oled) {
	const black = oled && mode === 'dark';
	const key = `${t.id} ${mode} ${black} ${t.css?.length ?? ''}`;
	if (!themeVars.has(key)) {
		const own = THEMES.find((x) => x.id === t.id);
		themeVars.set(key, own?.[mode] ? cssVars(derive(own, mode, black)).map(([k, v]) => `--gj-${k}:${v}`).join(';') : t.css ? hostVars(t.css, mode, black) : '');
	}
	return themeVars.get(key);
}

// The canvas shows the mode the app shows, or the other one for as long as that mode's themes are being picked.
let peek = null;

const CANVAS_TERM = [
	'<span data-a="8">~/code/app</span> <span data-a="4">main</span> <span data-a="3">±2</span> <span data-a="2">❯</span> git status --short',
	' <span data-a="1">M</span> src/theme.ts   <span data-a="2">A </span> notes.md',
	'<span data-a="9">error</span>: <span data-sel>æøå</span>  <span data-a="3">warning</span>: 2 skipped  <span data-a="2">✓</span> 1107 passed',
];

/** What a held canvas says of itself: that it is a preview, and of what. */
const previewHead = (of) => `<p class="gj-ap-head">${icon('eye', 'xs')}<b>Preview</b><span>${of}</span></p>`;

/** The agent rows' preview: three rows as they are set. */
const rowsCanvas = (ind, density) =>
	`<section class="gj-ap-canvas" aria-label="Preview" inert>${previewHead('Agents')}` +
	`<div class="gal-list" data-ind="${esc(ind)}" data-density="${esc(density)}">${['t12', 't32', 't41'].map((a) => row(find(a))).join('')}</div></section>`;

function appearanceCanvas(themes, ids, oled) {
	const mode = peek ?? shownMode();
	const theme = themes.find((t) => t.id === ids[mode] && t[mode]) ?? themes[0];
	const rows = [AGENTS.find((a) => a.state === 'blocked') ?? AGENTS[1], AGENTS.find((a) => a.state === 'done') ?? AGENTS[2]];
	// On a computer the app is around the settings, in what is set: only what they lie over is drawn.
	const app = desk()
		? '<div class="gj-ap-body"><div class="gj-ap-prose"><p class="gj-ap-prompt">Why are the headings so large?</p><h3>Heading sizes</h3><p>An <code>h1</code> took three lines. See <a>the design note</a>; the <strong>prose size</strong> now leads.</p><ul><li>Headings follow the text</li><li>Lists keep their rhythm</li></ul></div>'
		: `<div class="gj-ap-top">${topBar({ agent: FOCUSED, lines: 'one' })}</div>` +
			'<div class="gj-ap-body">' +
			`<div class="gal-list" data-ind="${esc(pick('ind', 'ring'))}" data-density="${esc(pick('density', 'roomy'))}">${rows.map((a) => row(a)).join('')}</div>` +
			'<div class="gj-ap-prose"><h3>Heading sizes</h3><p>On a phone an <code>h1</code> took three lines. See <a>the design note</a>; the <strong>prose size</strong> now leads.</p></div>';
	return (
		`<section class="gj-ap-canvas"${desk() ? ' data-desk' : ''} data-mode="${mode}" style="${varsOf(theme, mode, oled)}" aria-label="Preview" inert>` +
		previewHead(`${peek ? '' : 'Now · '}${esc(theme.short ?? theme.name)} · ${mode}${oled && mode === 'dark' ? ' · OLED black' : ''}`) +
		app +
		`<pre class="gj-ap-term">${CANVAS_TERM.join('\n')}</pre>` +
		'</div>' +
		'</section>'
	);
}

/** A theme as a small screen: a top bar with the action, three agent rows, a few lines of an answer, a terminal. */
function themeMini(t, mode, on, oled) {
	return (
		`<button class="gj-ap-mini" data-set="${mode}Theme" data-value="${esc(t.id)}" data-ap-mode="${mode}" aria-pressed="${String(on)}" style="${varsOf(t, mode, oled)}">` +
		'<span class="gj-ap-screen" aria-hidden="true">' +
		'<span class="gj-ap-bar"><i class="gj-ap-ring" data-s="working"></i><b></b><i class="gj-ap-pill"></i></span>' +
		'<span class="gj-ap-row"><i class="gj-ap-ring" data-s="blocked"></i><span><b></b><em data-s="blocked"></em></span></span>' +
		'<span class="gj-ap-row"><i class="gj-ap-ring" data-s="done"></i><span><b></b><em></em></span></span>' +
		'<span class="gj-ap-row"><i class="gj-ap-ring" data-s="error"></i><span><b></b><em data-s="error"></em></span></span>' +
		'<span class="gj-ap-lines"><b></b><em></em><em data-s="link"></em></span>' +
		`<span class="gj-ap-termbox">${[1, 2, 3, 4, 5, 6].map((n) => `<i style="background:var(--gj-ansi-${n})"></i>`).join('')}<b></b></span>` +
		'</span>' +
		`<span class="gj-ap-name">${esc(t.short ?? t.name)}</span>` +
		'</button>'
	);
}

const themeStrip = (themes, mode, title, id, oled) =>
	`<h2 class="gj-set-h gj-ap-h">${title}<span>${esc(themes.find((t) => t.id === id)?.name ?? id)}</span></h2>` +
	`<div class="gj-ap-strip" data-mode="${mode}" role="group" aria-label="${title}">${themes.filter((t) => t[mode]).map((t) => themeMini(t, mode, t.id === id, oled)).join('')}</div>`;

/** The main page's sections, in order. */
function mainSections() {
	const ind = pick('ind', 'ring');
	const density = pick('density', 'roomy');
	const scale = pick('scale', '100');
	const notify = pick('notify', 'on') !== 'off';
	const sample = { ...find('t12'), name: 'device proof', msg: 'Bash: adb install' };
	const appearance = pick('appearance', 'dark');
	const themes = themeChoices();
	const nameOf = (id) => themes.find((t) => t.id === id)?.name ?? id;
	const lightTheme = pick('lightTheme', DEFAULT_THEME);
	const darkTheme = pick('darkTheme', DEFAULT_THEME);
	const APPEARANCE = { auto: 'Auto', light: 'Light', dark: 'Dark' };
	const shown = appearance === 'light' ? nameOf(lightTheme) : appearance === 'dark' ? nameOf(darkTheme) : `${nameOf(lightTheme)} and ${nameOf(darkTheme)}`;
	const oledOn = pick('oledBlack', 'off') === 'on';
	const credits = themes.filter((t) => t.credit && (t.id === lightTheme || t.id === darkTheme)).map((t) => esc(t.credit));
	// The fonts (packages/theme/src/fonts.ts), each option's name drawn in its own font.
	const fontSeg = (name, role) =>
		seg(
			name,
			FONT_CHOICES[role].map((c) => {
				const f = fontFamily(role, c.id);
				return [c.id, f ? `<span style="font-family:'${esc(f.family)}'">${esc(c.name)}</span>` : esc(c.name)];
			}),
			pick(name, FONT_DEFAULTS[role]),
		).replace('class="gj-seg"', FONT_CHOICES[role].length > 3 ? 'class="gj-seg" data-wrap' : 'class="gj-seg"');
	const canvas = appearanceCanvas(themes, { light: lightTheme, dark: darkTheme }, oledOn);
	return [
		tier(
			'appearance',
			'Appearance',
			'palette',
			`${APPEARANCE[appearance] ?? 'Dark'} · ${shown} · ${scale} % · ${pick('lines', 'two') === 'one' ? 'one-line' : 'two-line'} top bar`,
			item('Appearance', desk() ? 'Auto follows the system' : 'Auto follows the phone', seg('appearance', [['auto', 'Auto', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']], appearance), ' data-stack') +
				item('OLED black', 'Black grounds for the dark theme', toggleSwitch(oledOn, 'OLED black', 'oledBlack')) +
				// The themes are small screens to pick from, between the section's two cards.
				`</div>${themeStrip(themes, 'light', 'Light theme', lightTheme, oledOn)}${themeStrip(themes, 'dark', 'Dark theme', darkTheme, oledOn)}<div class="gj-set-card">` +
				item('Display', `Auto: E-ink on an e-ink reader, else Screen. E-ink draws without colour washes, shadows or motion${isLive && live.prefs?.einkDetected ? `. Detected: ${esc(live.prefs.einkDetected)}` : ''}`, axisSeg(AXES.display), ' data-stack') +
				item('Zen', 'Puts away counts, ages, rings and second lines, and gives the text more room. What needs you still says so', axisSeg(AXES.zen), ' data-stack') +
				item('Density', autoText(AXES.dens), axisSeg(AXES.dens), ' data-stack') +
				item('Shape', autoText(AXES.shape), axisSeg(AXES.shape), ' data-stack') +
				item('Reading size', 'The native view’s text', axisSeg(AXES.read), ' data-stack') +
				item('UI font', 'The pages and the app’s own text', fontSeg('fontUi', 'ui'), ' data-stack') +
				item('Reading font', 'The agent’s answers in the native view', fontSeg('fontRead', 'read'), ' data-stack') +
				item('Mono font', 'Code and the terminal', fontSeg('fontMono', 'mono'), ' data-stack') +
				item(
					'Text size',
					`${scale} %`,
					`<div class="gj-scale"><span style="font-size:12px">A</span><div class="gj-scale-track">${SCALES.map((s) => `<button data-set="scale" data-value="${s}" aria-pressed="${String(s === scale)}" aria-label="${s} %"><i></i></button>`).join('')}</div><span style="font-size:20px">A</span></div>`,
					' data-stack',
				) +
				item('Top bar', 'Where the call sits while you are on one', seg('lines', [['two', 'Two lines'], ['one', 'One line']], pick('lines', 'two')), ' data-stack'),
			['Motion follows the system: with animations removed, nothing here moves.', ...credits].join(' '),
		),
		tier(
			'rows',
			'Agent rows',
			'list',
			`${IND.find(([v]) => v === ind)?.[1] ?? 'Ring'} · ${density === 'tight' ? 'compact' : 'roomy'}`,
			'<div class="gj-set-row" data-stack><span class="gj-set-text"><span class="gj-set-name">State indicator</span></span>' +
				`<div class="gj-tiles">${IND.map(([v, text]) => `<button class="gj-tile" data-set="ind" data-value="${v}" aria-pressed="${String(v === ind)}" data-ind="${v}"><span class="gj-tile-demo">${ringAvatar(sample)}${v === 'tag' ? '<span class="gj-tag" style="display:inline-block;--state:var(--gj-blocked);--state-soft:var(--gj-blocked-soft)">Waiting</span>' : ''}</span>${text}</button>`).join('')}</div></div>` +
				item('Density', '', seg('density', [['roomy', 'Roomy'], ['tight', 'Compact']], density)) +
				// Only an app that keeps it sends filters (iOS); elsewhere the panels are on auto.
				(isLive && live.prefs?.filters === undefined
					? ''
					: item('Machines and arrange', 'Chips, or two menus. Auto: menus where a panel is narrow', seg('filters', [['auto', 'Auto'], ['menus', 'Menus'], ['chips', 'Chips']], pick('filters', 'auto')), ' data-stack')),
			'The list of agents. The workspace panel is always compact.',
		),
		tier(
			'views',
			'Views',
			'message-square-text',
			`Claude Code and Codex, terminal ${get('termFont')} px`,
			item(`<span class="gj-set-kind">${agentMark('claude-code')}Claude Code</span>`, '', seg('viewClaude', [['native', 'Native view'], ['terminal', 'Terminal']], get('viewClaude'))) +
				item(`<span class="gj-set-kind">${agentMark('codex')}Codex</span>`, '', seg('viewCodex', [['native', 'Native view'], ['terminal', 'Terminal']], get('viewCodex'))) +
				item('Queue prompts', 'In the native view, a prompt written while the agent works waits as a row and goes when the turn ends. Off: it goes at once, and the agent takes it in at its next step', toggleSwitch(nativeQueueOn(), 'Queue prompts', 'nativeQueue')) +
				item('Fold the prompt box', 'In the native view, an empty prompt box is one row until you use it. Off: it always shows the model, the context and its other buttons', toggleSwitch(foldBoxOn(), 'Fold the prompt box', 'foldBox')) +
				(desk() ? '' : item('Keys on the rail', 'Match your keyboard’s columns. Narrower keys are also shorter', seg('railKeys', [['10', '10'], ['11', '11']], pick('railKeys', '11')))) +
				item(
					'Terminal font size',
					`<span class="gj-set-mono" style="font-size:${get('termFont')}px">~/code/gjetr $ npm run check</span>`,
					`<div class="gj-stepper"><button data-step="-1" aria-label="Smaller">${icon('minus', 's')}</button><b>${get('termFont')}</b><button data-step="1" aria-label="Larger">${icon('plus', 's')}</button></div>`,
				) +
				item(
					'Terminal colours',
					'The theme’s, or always one palette',
					seg('termColors', [['theme', 'Theme'], ['dark', 'Always dark'], ['light', 'Always light']], pick('termColors', 'theme')),
					' data-stack',
				) +
				// Only an app with both sends termKeys (iOS).
				(isLive && live.prefs?.termKeys === undefined
					? ''
					: item('Terminal keys', 'What the keys say. They send the same', seg('termKeys', [['text', 'Ctrl, Alt'], ['mac', 'Mac symbols']], pick('termKeys', 'text')), ' data-stack')) +
				(desk()
					? (app().engines?.length ?? 0) > 1
						? item('Terminal engine', 'What draws the terminals. Both are Ghostty inside, and what is open changes over at once', seg('terminalEngine', app().engines.map((e) => [e, e]), app().terminalEngine), ' data-stack')
						: ''
					: item('Terminal engine', 'Ghostty handles Claude Code’s synchronized redraws. termlib is kept for comparison', seg('terminalEngine', [['ghostty', 'Ghostty'], ['termlib', 'termlib']], app().terminalEngine))) +
				// Only an app that can keep the screen on sends keepAwake (iOS).
				(app().keepAwake === undefined
					? ''
					: item('Keep the screen on', 'While the app is open', seg('keepAwake', [['off', 'Off'], ['charging', 'While charging'], ['on', 'Always']], app().keepAwake), ' data-stack')),
			'The view an agent opens in the first time. After that it opens in the view you left it in. A shell is always a terminal.',
		),
		voiceTier(),
		// Usage (design 10).
		usageTier(),
		...(isLive
			? liveTail(notify)
			: [
				tier(
					'notifications',
					'Notifications',
					'bell',
					notify ? `On · ${sentSummary()}` : 'Off',
					item('Notifications', notify ? 'On' : 'Off: nothing is sent', sw('notify', 'Notifications')) +
						link('What is sent', '', esc(sentSummary()), 'settings.html?page=notifications').replace('class="gj-set-row"', `class="gj-set-row" data-subpage="notifications"${notify ? '' : ' data-off'}`) +
						item('Stay connected in the background', 'Keeps the link to the host when the app is closed, so notifications still arrive', sw('background', 'Stay connected in the background')),
					'The bell at the foot of the workspace panel is the first switch.',
				),
				callsTier(),
				connectionTier(),
			]),
	].map((t) => (t.id === 'appearance' ? { ...t, html: canvas + t.html } : t.id === 'rows' ? { ...t, html: rowsCanvas(ind, density) + t.html } : t));
}

/**
 * The page: the header, the list of sections, and the section (or the page under it, `sub`). `view` is how
 * far in the reader has gone: `list`, a `section`, or the `sub` page; what that shows is the stylesheet's.
 */
function tiersPage(view, current, layout) {
	const sections = mainSections();
	const cur = sections.find((x) => x.id === current) ?? sections[0];
	const deep = view === 'sub' ? 'Notifications' : cur.title;
	const nav = sections
		.map((x) => `<button class="gj-set-tab" data-section="${x.id}" aria-current="${String(x.id === cur.id)}">${icon(x.ico, 's')}<span><b>${x.title}</b><small>${esc(x.sum)}</small></span>${icon('chevron-right', 'xs')}</button>`)
		.join('');
	const body =
		view === 'sub'
			? `<header class="gj-set-subhead">${backLink('settings.html')}<h2 class="gj-panel-title">Notifications</h2></header>${notificationsPage()}`
			: sections.map((x) => `<div class="gj-set-sec" data-section="${x.id}"${x.id === cur.id ? ' data-current' : ''}>${x.html}</div>`).join('');
	return (
		`<section class="gj-set" data-view="${view}" data-layout="${layout}">` +
		`<header class="gj-set-head"${desk() ? ' data-desk' : ''}>${desk() && view === 'list' ? '' : backLink(view === 'list' ? 'workspace.html' : 'settings.html')}<h1 class="gj-panel-title"><span class="gj-set-top">Settings</span><span class="gj-set-deep">${esc(deep)}</span></h1>${desk() ? `<button class="gj-iconbtn" data-go="close" aria-label="Close settings" title="Close settings (Esc)">${icon('x')}</button>` : ''}</header>` +
		`<div class="gj-set-tiers"><nav class="gj-set-nav" aria-label="Sections">${nav}</nav><div class="gj-set-body">${body}</div></div>` +
		'</section>'
	);
}

const dot = (state) => `<i class="gj-set-dot" data-state="${state}"></i>`;

function notificationsPage() {
	const notify = pick('notify', 'on') !== 'off';
	const muted = mutedUntil();
	// In the app: the system may block notifications altogether; say so where it can be fixed.
	const blocked = isLive && live.prefs.canNotify === false
		? `<div class="gj-set-card">${link('Notifications are blocked', 'Nothing arrives until they are allowed for Gjetr', '<span class="gj-set-act">Allow</span>').replace('role="button"', 'role="button" data-go="androidNotifications"')}</div>`
		: '';
	const goLink = (title, value, to) => link(title, '', value).replace('role="button"', `role="button" data-go="${to}"`);
	return (
		`<div class="gj-set-page"${notify ? '' : ' data-muted'}>` +
		blocked +
		`<div class="gj-set-card" data-master>${item('All notifications', muted ? `Muted until ${muted}` : notify ? 'On' : 'Off: nothing below is sent', sw('notify', 'All notifications'))}</div>` +
		'<div class="gj-set-dim">' +
		section(
			'Send when',
			item(`${dot('blocked')}An agent needs permission`, desk() ? '' : 'Sound · pops up · Allow and Deny', sw('permission', 'An agent needs permission')) +
				item(`${dot('blocked')}An agent asks a question`, desk() ? '' : isLive ? 'Sound · pops up' : 'Sound · pops up · Reply', sw('question', 'An agent asks a question')) +
				item(`${dot('error')}An agent stops on an error`, desk() ? '' : 'Sound · pops up', sw('error', 'An agent stops on an error')) +
				item(`${dot('done')}An agent finishes`, desk() ? '' : 'Silent · waits in the shade', sw('done', 'An agent finishes')) +
				item(`${dot('error')}A machine becomes unreachable`, desk() ? '' : 'Sound · pops up', sw('machineDown', 'A machine becomes unreachable')),
			desk() ? '' : 'How each kind sounds is Android’s to set, per kind.',
		) +
		section(
			'About which agents',
			(offered('workers') ? item('Workers', 'Agents started by another agent. Off: their parent reports for them', sw('workers', 'Workers')) : '') +
				item('The agent on screen', 'Off: nothing is sent for what you are looking at', sw('onScreen', 'The agent on screen')) +
				// Muted spaces is drawn, not built: the app has no list of spaces to mute yet (F3b).
				(isLive ? '' : link('Muted spaces', '', 'None')),
		) +
		// An app whose gate holds nothing back (no calls, no quiet hours yet) leaves these out, and the section with them.
		(offered('inCall') || offered('quiet')
			? section(
					'Hold back',
					(offered('inCall') ? item('During a call', desk() ? 'CoS tells you instead' : 'CoS tells you instead of the phone buzzing', sw('inCall', 'During a call')) : '') +
						(offered('quiet')
							? item('Quiet hours', get('quiet') ? '23:00 – 07:00' : 'Off', sw('quiet', 'Quiet hours')) +
								item('Needs you gets through', 'Permissions and questions ignore quiet hours', sw('quietNeeds', 'Needs you gets through'), get('quiet') ? '' : ' data-off')
							: ''),
				)
			: '') +
		section(
			desk() ? 'Answers' : 'On the phone',
			// In the app only Allow and Deny exist (a Codex command): the host cannot take a reply yet.
			item('Answer from the notification', desk() ? 'Allow and Deny without opening the app' : isLive ? 'Allow and Deny without opening the app. Asks for unlock first' : 'Allow, Deny and Reply without opening the app. Asks for unlock first', sw('actions', 'Answer from the notification')) +
				(desk()
					? ''
					: item('On the lock screen', '', seg('lock', [['all', 'Show all'], ['hide', 'Hide what it asks']], get('lock')), ' data-stack') +
						goLink('Sound and vibration', 'System settings', 'androidNotifications')),
		) +
		'</div>' +
		(desk()
			? offered('background')
				? section('When the window is closed', item('Go on in the background', 'Gjetr stays connected without its window, so notifications still arrive', sw('background', 'Go on in the background')))
				: ''
			: section(
					'When the app is closed',
					item('Stay connected in the background', 'Keeps the link to the host. Android shows a permanent notification for it: status, and Call CoS', sw('background', 'Stay connected in the background')) +
						goLink('Battery', isLive && live.prefs.battery === 'optimized' ? 'Optimised' : 'Unrestricted', 'battery').replace('class="gj-set-row"', `class="gj-set-row"${get('background') ? '' : ' data-off'}`),
					'Without it, notifications arrive only while the app is open or you are on a call.',
				)) +
		'</div>'
	);
}

export function settingsPage(stage) {
	const q = new URLSearchParams(location.search);
	const layout = q.get('layout') === 'column' ? 'column' : 'tiers';
	const stored = () => {
		try {
			return localStorage.getItem('gj.set.section');
		} catch {
			return null;
		}
	};
	let current = q.get('section') ?? stored() ?? 'appearance';
	let view = q.get('page') === 'notifications' ? 'sub' : q.get('section') ? 'section' : 'list';
	if (view === 'sub') current = 'notifications';
	let redraw = null;
	let sentDepth = -1;

	/** Two panes or stacked, as the stylesheet laid the page out at its width now. */
	const twoPane = () => {
		const tiers = stage.querySelector('.gj-set-tiers');
		return !!tiers && getComputedStyle(tiers).getPropertyValue('--gj-tiers').trim() === 'two';
	};
	/** How many steps Back has inside the page before it leaves it. */
	const depth = () => {
		if (view === 'sub') return layout === 'tiers' && !twoPane() ? 2 : 1;
		return view === 'section' && layout === 'tiers' && !twoPane() ? 1 : 0;
	};
	const tellDepth = () => {
		const d = depth();
		if (!live || d === sentDepth) return;
		sentDepth = d;
		live.post({ v: 1, t: 'depth', depth: d });
	};
	/** What the section scrolls in: its own pane, or the page. */
	const scroller = () => (twoPane() ? stage.querySelector('.gj-set-body') : document.scrollingElement);
	const draw = () => {
		applyTheme();
		const scroll = stage.querySelector('.gj-set-body') ? scroller().scrollTop : 0;
		const listed = stage.querySelector('.gj-set-nav')?.scrollTop ?? 0;
		// A field being typed in outlives the redraw (each world the app sends redraws the page).
		const f = document.activeElement?.matches?.('[data-keep]') ? document.activeElement : null;
		const kept = f && { key: f.dataset.keep, value: f.value, from: f.selectionStart, to: f.selectionEnd };
		if (current === 'connection' || layout === 'column') checkHooks(draw);
		const strips = [...stage.querySelectorAll('.gj-ap-strip')].map((x) => x.scrollLeft);
		keepFocus(stage, () => {
			stage.innerHTML = tiersPage(view, current, layout);
		});
		stage.querySelectorAll('.gj-ap-strip').forEach((x, i) => {
			if (strips[i] !== undefined) x.scrollLeft = strips[i];
			else x.scrollLeft = Math.max(0, (x.querySelector('[aria-pressed="true"]')?.offsetLeft ?? 0) - x.offsetLeft - 16);
		});
		const tiers = stage.querySelector('.gj-set-tiers');
		tiers.style.setProperty('--gj-set-above', `${Math.round(tiers.getBoundingClientRect().top + document.scrollingElement.scrollTop)}px`);
		// The canvas is held under whatever is held above it (the gallery's bar, the page's head).
		const held = [...document.querySelectorAll('.gal, .gj-set-head')].filter((x) => getComputedStyle(x).position === 'sticky').reduce((h, x) => h + x.getBoundingClientRect().height, 0) * (twoPane() ? 0 : 1);
		stage.querySelectorAll('.gj-ap-canvas').forEach((x) => x.style.setProperty('--gj-ap-held', `${Math.round(held)}px`));
		scroller().scrollTop = scroll;
		stage.querySelector('.gj-set-nav').scrollTop = listed;
		if (kept) {
			const el = stage.querySelector(`[data-keep="${kept.key}"]`);
			if (el) {
				el.value = kept.value;
				el.focus({ preventScroll: true });
				el.setSelectionRange(kept.from, kept.to);
			}
		}
		tellDepth();
	};
	const go = (nextView, section = current) => {
		view = nextView;
		current = section;
		draw();
		scroller().scrollTop = 0;
	};
	/** One step back inside the page; false when there is none left and Back leaves the page. */
	const back = () => {
		if (view === 'sub') go('section', 'notifications');
		else if (depth() > 0) go('list');
		else return false;
		return true;
	};

	/** Asks the host, through the app, to store a setting; the app's next prefs carry what it stored. */
	const setHost = (body) => {
		if (!isLive) {
			if ('requireTap' in body) SAMPLE.requireTap = body.requireTap;
			else if ('parkAfterSec' in body) SAMPLE.parkAfter = body.parkAfterSec;
			else if (body.live) SAMPLE.live = { ...SAMPLE.live, [body.live.kind]: body.live.provider };
			return draw();
		}
		hostAsk.busy = true;
		hostAsk.error = '';
		draw();
		live
			.request({ t: 'host.setting', ...body })
			.catch((err) => {
				hostAsk.error = `Not saved: ${failed(err)}`;
			})
			.finally(() => {
				hostAsk.busy = false;
				draw();
			});
	};
	/** Installs Claude's hook on [m] once the reader has said yes. */
	const installHook = async (m) => {
		const yes = await confirmSheet(live ?? { onBack: null, post() {} }, `Install the Claude hook on ${m}?`, HOOK_CONFIRM, 'Install');
		// The sheet said depth 0 as it closed; the page may be deeper than that.
		sentDepth = -1;
		tellDepth();
		if (!yes) return;
		if (!isLive) {
			hooks.set(m, { machine: m, state: 'installed' });
			return draw();
		}
		hooks.set(m, { installing: true });
		draw();
		live
			.request({ t: 'claude.hook', machine: m, action: 'install' })
			.then((h) => hooks.set(m, h), (err) => hooks.set(m, { error: failed(err) }))
			.finally(draw);
	};
	/** The own stream's address, from its field. */
	const useStream = () => {
		const v = stage.querySelector('[data-keep=stream]')?.value.trim();
		if (!v) return;
		if (isLive) setPick('holdStream', v);
		else SAMPLE.holdStream = v;
		draw();
	};
	stage.addEventListener('change', (e) => {
		if (e.target.matches?.('[data-live-kind]')) {
			const kind = e.target.dataset.liveKind;
			return e.target.value === app().live?.[kind] ? undefined : setHost({ live: { kind, provider: e.target.value } });
		}
		if (e.target.matches?.('[data-device]')) return setPick(e.target.dataset.device, e.target.value);
		if (e.target.matches?.('[data-tts-voice]')) return void localStorage.setItem(ACTIVE_TTS_KEY, e.target.value);
		if (e.target.matches?.('[data-stt-profile]')) {
			if (e.target.value) localStorage.setItem(ACTIVE_STT_KEY, e.target.value);
			else localStorage.removeItem(ACTIVE_STT_KEY);
			return;
		}
		if (!e.target.matches?.('[data-dictation-language]')) return;
		// Auto is stored as such: no key falls back to an older profile's language.
		localStorage.setItem(DICTATION_LANGUAGE_KEY, e.target.value);
	});
	stage.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' && e.target.matches?.('[data-keep=stream]')) useStream();
	});
	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-set], [data-switch], [data-step], [data-stream-use], [data-hook]');
		// A tap on a disabled control's inside still bubbles here (the host's settings while it has not said).
		if (!t || t.disabled) return;
		if (t.dataset.apMode) peek = t.dataset.apMode === shownMode() ? null : t.dataset.apMode;
		else if (t.dataset.set === 'appearance') peek = null;
		if (t.dataset.streamUse !== undefined) return useStream();
		if (t.dataset.hook) return void installHook(t.dataset.hook);
		if (t.dataset.set === 'autoRead') {
			localStorage.setItem(AUTO_READ_KEY, t.dataset.value);
			return draw();
		}
		if (t.dataset.switch === 'nativeQueue') {
			localStorage.setItem(NATIVE_QUEUE_KEY, nativeQueueOn() ? 'off' : 'on');
			return draw();
		}
		if (t.dataset.switch === 'foldBox') {
			localStorage.setItem(FOLD_BOX_KEY, foldBoxOn() ? 'off' : 'on');
			return draw();
		}
		if (t.dataset.switch === 'requireTap') return setHost({ requireTap: app().requireTap !== true });
		if (t.dataset.set === 'parkAfter') return Number(t.dataset.value) === app().parkAfter ? undefined : setHost({ parkAfterSec: Number(t.dataset.value) });
		if (APP_SWITCH.has(t.dataset.switch)) {
			if (isLive) setPick(t.dataset.switch, app()[t.dataset.switch] ? 'off' : 'on');
			else SAMPLE[t.dataset.switch] = !SAMPLE[t.dataset.switch];
		} else if (APP_SET.has(t.dataset.set)) {
			if (isLive) setPick(t.dataset.set, t.dataset.value);
			else SAMPLE[t.dataset.set] = t.dataset.value;
		} else if (t.dataset.step && isLive) setPick('termFont', String(Math.max(9, Math.min(18, get('termFont') + Number(t.dataset.step)))));
		else if (t.dataset.step) local.termFont = Math.max(9, Math.min(18, local.termFont + Number(t.dataset.step)));
		else if (t.dataset.switch === 'notify') setPick('notify', pick('notify', 'on') === 'off' ? 'on' : 'off');
		else if (t.dataset.switch === 'oledBlack') {
			setPick('oledBlack', pick('oledBlack', 'off') === 'on' ? 'off' : 'on');
			toGallery('oledBlack', pick('oledBlack', 'off'));
		}
		else if (t.dataset.switch && isLive && FLAGS.has(t.dataset.switch)) setPick(t.dataset.switch, get(t.dataset.switch) ? 'off' : 'on');
		else if (t.dataset.switch) local[t.dataset.switch] = !local[t.dataset.switch];
		else if (t.dataset.set in local && !(isLive && APP_KEPT.has(t.dataset.set))) local[t.dataset.set] = t.dataset.value;
		else {
			setPick(t.dataset.set, t.dataset.value);
			toGallery(t.dataset.set, t.dataset.value);
		}
		redraw?.();
		draw();
	});
	// The two tiers and the page under Notifications are the page's own: in and back out without the app.
	// Back at the top is a link to the workspace in the gallery, and the app's to act on in the app.
	stage.addEventListener(
		'click',
		(e) => {
			// A tab in the list, not the section around a control (a tap on Day is a setting, not a way into Appearance).
			const t = e.target.closest('.gj-set-tab[data-section], [data-subpage], [data-go]');
			if (!t) return;
			if (t.dataset.section) {
				try {
					localStorage.setItem('gj.set.section', t.dataset.section);
				} catch {
					/* a file:// page may have no storage */
				}
				go('section', t.dataset.section);
			} else if (t.dataset.subpage) go('sub', 'notifications');
			else if (t.dataset.go === 'back' && back()) {
				/* stepped back inside the page */
			} else if (isLive && live) live.post({ v: 1, t: 'go', to: t.dataset.go === 'close' ? 'back' : t.dataset.go });
			else return;
			e.preventDefault();
			e.stopPropagation();
		},
		true,
	);
	// Turning the phone or docking a window changes the page's width, and with it how deep Back goes.
	new ResizeObserver(() => tellDepth()).observe(stage);

	if (isLive) {
		live = startLive((kind) => {
			if (kind === 'focus' || kind === 'step') return;
			if (!live.data || !live.prefs) return;
			document.getElementById('gal')?.remove();
			draw();
			document.documentElement.dataset.ready = '1';
		});
		if (!live) return;
		live.onBack = () => {
			if (!back()) live.post({ v: 1, t: 'go', to: 'back' });
		};
		useLive(live);
		pageKeys(stage, { back: () => live.onBack?.() });
		return;
	}
	redraw = galleryBar(
		'Settings',
		[
			{ name: 'page', label: 'page', options: [['main', 'settings'], ['notifications', 'notifications']], value: () => (view === 'sub' ? 'notifications' : 'main') },
		],
		() => {
			const sub = pick('page', 'main') === 'notifications';
			if (sub !== (view === 'sub')) go(sub ? 'sub' : 'list', sub ? 'notifications' : current);
			else draw();
		},
	);
	if (pick('quiet', '')) local.quiet = true;
	draw();
}
