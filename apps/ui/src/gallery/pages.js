// The spec pages: index, tokens, the agent row, the top bar, and the bar over the plugin's native view.
import { AGENTS, COS, FOCUSED } from './fixture.js';
import { counts, embedded, esc, galleryBar, pick, row, rowChoices, topBar } from './lib.js';

const find = (addr) => AGENTS.find((x) => x.addr === addr);
export const cap = (title, note = '') => `<div class="gal-cap"><b>${title}</b>${note ? ` · ${note}` : ''}</div>`;
export const note = (text, first = false) => `<p class="gal-note"${first ? ' style="padding-top:16px"' : ''}>${text}</p>`;

export function indexPage(stage) {
	const pages = [
		['tokens.html', '1 · Tokens', 'Colour, type, space, radii, touch size, motion and the state colours. Two themes.', 'night · day'],
		['row.html', '2 · Agent row', 'What a row shows. Ring and roomy are the defaults; the other indicators and compact are settings.', 'ring · dot · edge · tag'],
		['agents.html', '3 · Agents (right panel)', '26 agents on three machines, four arrangements, machine chips.', 'Needs me · Space · Machine · Recent'],
		['workspace.html', '4 · Workspace (left panel)', 'Machines → spaces → tabs → terminals, shells too. New agent, the bell and Settings at the foot.', 'three machines · one machine'],
		['topbar.html', '5 · Top bar and voice strip', 'One line without voice; the voice strip above it during a call. No panel buttons, one icon to switch view.', 'two lines · one line'],
		['native.html', '6 · Native view', "The plugin's own view under the top bar: headings as labels, rounded prompt box.", 'real code, made-up session'],
		['terminal.html', '7 · Terminal chrome', 'The one-row key rail with latches and Enter, and the direction key in both keyboard states.', 'a drawing; the terminal is native'],
		['notifications.html', '8 · Notifications', 'What Android shows: needs you, done, error, and the permanent one that keeps the link.', 'shade · lock screen · heads-up'],
		['settings.html', '9 · Settings', 'Every setting there is, and the page for what is sent as a notification.', 'main · notifications'],
		['usage.html', '10 · Usage', 'How much of each Claude and Codex account is spent: widget, notification line, usage page, session sheet, list badge.', 'bar · ring · old picture'],
		['usage-lab.html', '10b · Usage lab', 'Layout options for the open dock at the foot of a side panel and for the widget at 4 × 3 and 4 × 4 cells: table, bands, lead, columns, dials.', 'roomy · tight · live · trouble · no link'],
	];
	galleryBar('gjetr-live · design round 2', []);
	stage.innerHTML =
		note('Real HTML and CSS with made-up data. The theme switches at the top right of every page. What you pick on the Settings page (indicator, density, top bar lines, notifications) follows you to the other pages, as it will in the app.', true) +
		`<div class="gal-cards">${pages.map(([href, title, text, variants]) => `<a class="gal-card" href="${href}"><b>${title}</b><span>${text}</span><small>${variants}</small></a>`).join('')}</div>`;
}

export function tokensPage(stage) {
	const groups = [
		['Surfaces', ['canvas', 'surface', 'surface-raised', 'surface-high', 'border', 'border-strong']],
		['Text and action', ['text', 'text-muted', 'text-faint', 'accent', 'on-accent', 'link']],
		['State', ['blocked', 'done', 'working', 'idle', 'error']],
		['State, quiet', ['blocked-soft', 'done-soft', 'working-soft', 'idle-soft', 'error-soft']],
		['Voice and terminal', ['call', 'hangup', 'call-soft', 'term-bg', 'term-fg', 'scrim']],
	];
	const sizes = ['2xs', 'xs', 'sm', 'base', 'lg', 'xl'];
	const spaces = [1, 2, 3, 4, 5, 6, 7, 8];
	const radii = ['xs', 's', 'm', 'l', 'xl', 'pill'];
	const states = [['blocked', 'Needs you'], ['done', 'Done, not seen'], ['working', 'Working'], ['idle', 'Idle'], ['error', 'Error']];
	const draw = () => {
		const css = getComputedStyle(document.documentElement);
		const val = (name) => css.getPropertyValue(`--gj-${name}`).trim();
		stage.innerHTML =
			note('Everything in the gallery reads these variables. A theme is a few seeds in <code>packages/theme</code>, computed into <code>themes.css</code>; no sheet has a colour value. The same file will generate the Kotlin tokens for the native frame.', true) +
			groups
				.map(
					([title, names]) =>
						`<h2 class="gal-h">${title}</h2><div class="gal-swatches">${names.map((n) => `<div class="gal-swatch"><i style="background:var(--gj-${n})"></i><span>--gj-${n}<small>${esc(val(n))}</small></span></div>`).join('')}</div>`,
				)
				.join('') +
			'<h2 class="gal-h">State in use</h2><div class="gal-list" data-ind="ring" data-density="tight">' +
			states.map(([s, label]) => row({ addr: s, machine: 'xl', name: label, agent: 'claude-code', state: s, min: 3, kind: 'permission', msg: s === 'blocked' ? 'Bash: npm run check' : s === 'error' ? 'API error 529' : s === 'working' ? 'running the tests' : '', space: 'gjetr-live', tab: 'design' })).join('') +
			'</div>' +
			'<h2 class="gal-h">Type</h2>' +
			sizes.map((s) => `<div class="gal-spec"><code>--gj-text-${s}</code><span style="font-size:var(--gj-text-${s})">The agent is waiting for you</span></div>`).join('') +
			'<div class="gal-spec"><code>--gj-font-mono</code><span style="font-family:var(--gj-font-mono);font-size:var(--gj-text-sm)">mac/t7 ~/code</span></div>' +
			'<div class="gal-spec"><code>headings</code><span><b style="font-size:var(--gj-h1)">h1 1.25</b> · <b style="font-size:var(--gj-h2)">h2 1.125</b> · <b style="font-size:var(--gj-h3)">h3 1</b></span></div>' +
			'<h2 class="gal-h">Space</h2>' +
			spaces.map((n) => `<div class="gal-spec"><code>--gj-space-${n}</code><span class="gal-bar" style="width:var(--gj-space-${n})"></span><small>${val(`space-${n}`)}</small></div>`).join('') +
			'<h2 class="gal-h">Radii</h2>' +
			radii.map((r) => `<div class="gal-spec"><code>--gj-radius-${r}</code><span class="gal-box" style="border-radius:var(--gj-radius-${r})"></span><small>${val(`radius-${r}`)}</small></div>`).join('') +
			'<h2 class="gal-h">Touch size and heights</h2>' +
			[['touch', 'smallest thing you press'], ['row-tight', 'row, compact'], ['bar', 'top bar'], ['row-roomy', 'row, roomy'], ['key', 'rail key, high'], ['strip', 'voice strip']]
				.map(([n, t]) => `<div class="gal-spec"><code>--gj-${n}</code><span class="gal-box" style="height:var(--gj-${n});width:var(--gj-${n})"></span><small>${val(n)} · ${t}</small></div>`)
				.join('') +
			'<h2 class="gal-h">Motion</h2>' +
			'<div class="gal-spec"><code>--gj-ease</code><span class="gal-mover"></span></div>' +
			`<div class="gal-spec"><code>durations</code><small>fast ${val('dur-fast')} · normal ${val('dur')} · slow ${val('dur-slow')} · pulse ${val('pulse')} · turn ${val('spin')}</small></div>` +
			note('With "remove animations" on in the system, nothing moves; state still reads from colour, shape and the word.');
	};
	galleryBar('Tokens', [], draw);
	draw();
}

export function rowPage(stage) {
	const spec = [
		['blocked · permission', find('t12')],
		['blocked · question', find('t31')],
		['done, not seen', find('t41')],
		['working · with progress', find('t32')],
		['working · no progress', find('t52')],
		['idle', find('t21')],
		['error', find('t34')],
		['pinned', { ...find('t42'), pinned: true }],
		['on a machine we cannot reach', find('vps/t2'), { machine: true }],
		['under All machines: the machine shows', find('mac/t5'), { machine: true }],
		['workers started by another agent', find('t7'), {}, [find('t13'), find('t14')]],
	];
	const draw = () => {
		stage.innerHTML =
			note('A row shows: the mark of the agent type · name · time since it last changed · a second line (what it asks or does when it waits or works, else space · tab) · the machine only under All machines · a pin when pinned. What waits on you, and what finished while you looked elsewhere, has a heavier name. <b>Ring</b> and <b>roomy</b> are the defaults; the rest are settings.', true) +
			`<div data-ind="${pick('ind', 'ring')}" data-density="${pick('density', 'roomy')}">` +
			spec
				.map(([title, agent, opts, children]) => `${cap(title)}<div class="gal-list">${row(agent, opts ?? {})}${(children ?? []).map((c) => row(c, { child: true })).join('')}</div>`)
				.join('') +
			'</div>';
	};
	galleryBar('Agent row', rowChoices(), draw);
	draw();
}

const MOCK_NATIVE =
	'<div class="gj-mock"><p class="gj-mock-prompt">Draw the key rail on one row and show it at 360 and 412.</p><p>I will start with the latches, since every other key depends on them.</p></div>';
const MOCK_TERM =
	'<pre class="gj-term" style="min-height:96px"><span class="t-dim">●</span> Drawing the key rail on one row\n  <span class="t-dim">⎿</span> <span class="t-green">Write</span> apps/ui/src/gallery/terminal.js\n\n<span class="t-blue">✻</span> Drawing… <span class="t-dim">(42s · esc to interrupt)</span></pre>';
const MOCK_COS =
	'<div class="gj-mock"><p>Three are waiting for you. The first is a permission in gjetr-live: the device proof wants to install the debug build.</p><p class="gj-mock-prompt">Allow it, and read me the question from fiken.</p></div>';

const SAYS = '<b>CoS</b> Three are waiting for you. The first is a permission in gjetr-live.';
const YOU = '<b>You</b> Allow it, and read me the question from fiken.';
const call = (state, more = {}) => ({ mode: 'call', line: 'CoS', time: '02:14', state, elsewhere: true, ...more });

export function topbarPage(stage) {
	const frames = [
		{ title: 'no voice', voice: null, view: 'native' },
		{ title: 'no voice · the terminal is showing', voice: null, view: 'terminal', note: 'the icon shows the other view' },
		{ title: 'ringing', voice: call('ringing', { time: '' }), view: 'native' },
		{ title: 'on a call · CoS speaks', voice: call('speaking', { caption: SAYS }), view: 'native', note: 'the caption is one line, only while something is said' },
		{ title: 'on a call · you speak', voice: call('listening', { caption: YOU }), view: 'terminal' },
		{ title: 'muted', voice: call('muted'), view: 'native' },
		{ title: 'on hold', voice: call('hold'), view: 'native', note: 'the voice is let go, the call stands' },
		{ title: 'the call is what is on screen', voice: call('speaking', { elsewhere: false, caption: SAYS }), view: 'native', agent: COS, two: true, note: 'no arrow on the strip, and no view to switch' },
		{ title: 'later · reading aloud', voice: { mode: 'read', state: 'reading', line: 'design round 2', time: '0:48', elsewhere: false }, view: 'native', two: true, note: 'same strip, another voice mode' },
		{ title: 'later · dictation', voice: { mode: 'dictate', state: 'dictating', line: 'design round 2', time: '0:07', caption: '<b>You</b> and put the minus key under the slash', elsewhere: false }, view: 'native', two: true },
	];
	const NOTES = {
		two: '<b>Two lines, the default.</b> Without voice the bar is one line of 52 px. During a call the voice strip sits above it: who is on the line, the state, the time, then mute, hold and hang up, always in the same three places. The strip stays when you look at another session; then it carries an arrow and takes you to the line. The bar keeps the whole name, since the call button gives way to the strip.',
		one: '<b>One line, the setting.</b> Voice lives in the bar as a pill: tap its icon to mute, the time to open the call screen. Hold is on the call screen only. The caption takes a line of its own only while something is said. 44 px lower during a call, and less of the name.',
	};
	const draw = () => {
		const lines = pick('lines', 'two');
		const waiting = counts(AGENTS);
		stage.innerHTML =
			note(NOTES[lines], true) +
			frames
				.map((f, i) => ({ f, i }))
				.filter(({ f }) => lines === 'two' || !f.two)
				.map(
					({ f, i }) =>
						cap(f.title, f.note) +
						`<div class="gj-frame" data-frame="${i}">${topBar({ agent: f.agent ?? FOCUSED, lines, view: f.view, voice: f.voice, waiting, usage: pick('usageBar', 'off'), files: pick('files', '0') === '1' ? 3 : 0 })}` +
						(f.agent ? MOCK_COS : f.view === 'native' ? MOCK_NATIVE : MOCK_TERM) +
						'</div>',
				)
				.join('') +
			note('Not in the bar: buttons for the two panels (they come in from the edges), Settings and the bell (at the foot of the workspace panel). The pill with the two counts opens the agents panel on what needs you.');
	};
	stage.addEventListener('click', (e) => {
		const t = e.target.closest('[data-toggle-view], [data-mute], [data-hold]');
		if (!t || t.disabled) return;
		const f = frames[Number(t.closest('[data-frame]').dataset.frame)];
		if (t.dataset.toggleView !== undefined) f.view = f.view === 'native' ? 'terminal' : 'native';
		else if (t.dataset.mute !== undefined) f.voice.state = f.voice.state === 'muted' ? 'listening' : 'muted';
		else f.voice.state = f.voice.state === 'hold' ? 'listening' : 'hold';
		draw();
	});
	galleryBar(
		'Top bar and voice strip',
		[
			{ name: 'lines', label: 'top bar', options: [['two', 'two lines'], ['one', 'one line']], value: () => pick('lines', 'two') },
			{ name: 'usageBar', label: 'usage', options: [['off', 'off'], ['bars', 'bars'], ['ring', 'ring'], ['pct', '%'], ['context', 'context']], value: () => pick('usageBar', 'off') },
			{ name: 'files', label: 'files', options: [['0', 'none'], ['1', '3 files']], value: () => pick('files', '0') },
		],
		draw,
	);
	draw();
}

/** The bar over the plugin's native view (native.html): the page's other script mounts the view itself. */
export function nativePage() {
	const host = document.getElementById('topbar');
	// In the phone app the frame is native, and the bar's buttons would lead nowhere: the view alone.
	if (embedded()) {
		host.remove();
		galleryBar('Native view', []);
		return;
	}
	const draw = () => {
		const voice = pick('call', '') ? call('speaking', { caption: SAYS }) : null;
		host.innerHTML = topBar({ agent: FOCUSED, lines: pick('lines', 'two'), view: 'native', waiting: counts(AGENTS), voice });
	};
	galleryBar('Native view', [], draw);
	draw();
}
