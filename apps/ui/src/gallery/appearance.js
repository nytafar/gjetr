// A sketch for the appearance settings (design 13, the theme picker): a canvas that shows the app as it is
// set right now, a row of small screens per mode to pick a theme from, and the other axes under them.
// A lab page: not in the app's bundle. The canvas and the small screens take a theme's colours as custom
// properties on themselves, so each shows its own theme whatever the page around it wears.
import { AXIS_DEFAULTS, FONT_CHOICES, FONT_DEFAULTS, THEMES, cssVars, derive, fontFamily } from '../../../../packages/theme/src/index.ts';
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { applyTheme, esc, galleryBar, pick, row, setPick, toggleSwitch, topBar } from './lib.js';

const style = (theme, mode, oled) => cssVars(derive(theme, mode, oled && mode === 'dark')).map(([k, v]) => `--gj-${k}:${v}`).join(';');
const themeOf = (id) => THEMES.find((t) => t.id === id) ?? THEMES[0];
const having = (mode) => THEMES.filter((t) => t[mode]);

/** The mode the app shows: the appearance setting, with Auto as the device says. */
const shownMode = () => {
	const a = pick('appearance', 'dark');
	return a === 'auto' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : a;
};
const picked = (mode) => {
	const id = pick(mode === 'light' ? 'lightTheme' : 'darkTheme', 'default');
	return themeOf(id)[mode] ? id : 'default';
};
const oled = () => pick('oledBlack', 'off') === 'on';

/** The page itself wears what is set, as the app would. */
function wear() {
	const mode = shownMode();
	setPick('theme', mode === 'light' ? 'dag' : 'natt');
	setPick('skin', picked(mode));
	setPick('oled', oled() ? '1' : '0');
	applyTheme();
}

// The canvas shows the mode the app shows, or the other one for as long as its row is the one being touched.
let peek = null;

const TERM = [
	'<span data-a="8">~/code/app</span> <span data-a="4">main</span> <span data-a="3">±2</span> <span data-a="2">❯</span> git status --short',
	' <span data-a="1">M</span> src/theme.ts   <span data-a="2">A </span> blåbær.md',
	'<span data-a="9">error</span>: <span data-sel>æøå</span>  <span data-a="3">warning</span>: 2 skipped  <span data-a="2">✓</span> 1107 passed',
];

function canvas() {
	const mode = peek ?? shownMode();
	const theme = themeOf(picked(mode));
	const black = oled() && mode === 'dark';
	const rows = [AGENTS.find((a) => a.state === 'blocked') ?? AGENTS[1], AGENTS.find((a) => a.state === 'done') ?? AGENTS[2]];
	return (
		`<section class="ap-canvas" data-mode="${mode}" style="${style(theme, mode, oled())}" aria-label="Preview">` +
		`<div class="ap-cv-top">${topBar({ agent: FOCUSED, lines: 'one' })}</div>` +
		'<div class="ap-cv-body">' +
		`<div class="gal-list ap-cv-rows" data-ind="${esc(pick('ind', 'ring'))}" data-density="roomy">${rows.map((a) => row(a)).join('')}</div>` +
		'<div class="ap-cv-prose"><h3>Heading sizes</h3><p>On a phone an <code>h1</code> took three lines. See <a href="#">the design note</a>; the <strong>prose size</strong> now leads.</p></div>' +
		`<pre class="lab-term ap-cv-term">${TERM.join('\n')}</pre>` +
		'</div>' +
		`<p class="ap-cv-tag">${peek ? 'Preview' : 'Now'} · ${esc(theme.name)} · ${mode}${black ? ' · OLED black' : ''}</p>` +
		'</section>'
	);
}

/** A theme as a small screen: a top bar, two agent rows, a few lines of an answer, the action, a terminal. */
function mini(theme, mode) {
	const on = picked(mode) === theme.id;
	return (
		`<button class="ap-mini" data-ap="theme" data-mode="${mode}" data-value="${esc(theme.id)}" aria-pressed="${on}" style="${style(theme, mode, oled())}">` +
		'<span class="ap-m-screen" aria-hidden="true">' +
		'<span class="ap-m-bar"><i class="ap-m-ring" data-s="working"></i><b></b><i class="ap-m-pill"></i></span>' +
		'<span class="ap-m-row"><i class="ap-m-ring" data-s="blocked"></i><span><b></b><em data-s="blocked"></em></span></span>' +
		'<span class="ap-m-row"><i class="ap-m-ring" data-s="done"></i><span><b></b><em></em></span></span>' +
		'<span class="ap-m-row"><i class="ap-m-ring" data-s="error"></i><span><b></b><em data-s="error"></em></span></span>' +
		'<span class="ap-m-prose"><b></b><em></em><em data-s="link"></em></span>' +
		`<span class="ap-m-term">${[1, 2, 3, 4, 5, 6].map((n) => `<i style="background:var(--gj-ansi-${n})"></i>`).join('')}<b></b></span>` +
		'</span>' +
		`<span class="ap-m-name">${esc(theme.name)}</span>` +
		'</button>'
	);
}

const strip = (mode, title) =>
	`<div class="ap-set"><h2 class="gj-set-h">${title}<span class="ap-count">${esc(themeOf(picked(mode)).name)}</span></h2>` +
	`<div class="ap-strip" data-mode="${mode}"${pick('picker', 'strip') === 'grid' ? ' data-grid' : ''}>${having(mode).map((t) => mini(t, mode)).join('')}</div></div>`;

const seg = (name, options, value, wrap = false) =>
	`<div class="gj-seg" data-inline${wrap ? ' data-wrap' : ''} role="group">${options.map(([v, text, ico]) => `<button data-ap="${name}" data-value="${v}" aria-pressed="${String(String(value) === String(v))}">${ico ? icon(ico, 's') : ''}${text}</button>`).join('')}</div>`;
const item = (title, sub, control) =>
	`<div class="gj-set-row" data-stack><span class="gj-set-text"><span class="gj-set-name">${title}</span>${sub ? `<span class="gj-set-sub">${sub}</span>` : ''}</span>${control}</div>`;
const fontSeg = (name, role) =>
	seg(
		name,
		FONT_CHOICES[role].map((c) => {
			const f = fontFamily(role, c.id);
			return [c.id, f ? `<span style="font-family:'${esc(f.family)}'">${esc(c.name)}</span>` : esc(c.name)];
		}),
		pick(name, FONT_DEFAULTS[role]),
		FONT_CHOICES[role].length > 3,
	);

function rows() {
	const DENS = [['compact', 'Compact'], ['standard', 'Standard'], ['airy', 'Airy']];
	const SHAPE = [['square', 'Square'], ['soft', 'Soft'], ['round', 'Round']];
	return (
		'<div class="gj-set-card">' +
		item('Appearance', 'Auto follows the phone', seg('appearance', [['auto', 'Auto', 'monitor'], ['light', 'Light', 'sun'], ['dark', 'Dark', 'moon']], pick('appearance', 'dark'))) +
		`<div class="gj-set-row"><span class="gj-set-text"><span class="gj-set-name">OLED black</span><span class="gj-set-sub">Black grounds for the dark theme</span></span>${toggleSwitch(oled(), 'OLED black', 'oledBlack').replace('data-switch=', 'data-ap=')}</div>` +
		'</div>'
	) + '<!--strips-->' + (
		'<h2 class="gj-set-h">Layout and type</h2><div class="gj-set-card">' +
		item('Density', '', seg('dens', DENS, pick('dens', AXIS_DEFAULTS.phone.density))) +
		item('Shape', '', seg('shape', SHAPE, pick('shape', AXIS_DEFAULTS.phone.shape))) +
		item('Reading size', 'The native view’s text', seg('read', [['follow', 'Density’s'], ['s', 'S'], ['m', 'M'], ['l', 'L']], pick('read', 'follow'))) +
		item('UI font', '', fontSeg('fontUi', 'ui')) +
		item('Reading font', 'The agent’s answers', fontSeg('fontRead', 'read')) +
		item('Mono font', 'Code and the terminal', fontSeg('fontMono', 'mono')) +
		'</div>'
	);
}

export function appearancePage(stage) {
	const draw = (keep = true) => {
		const at = keep ? [...stage.querySelectorAll('.ap-strip')].map((s) => s.scrollLeft) : [];
		const where = pick('canvas', 'top');
		const body = rows().replace('<!--strips-->', strip('light', 'Light theme') + strip('dark', 'Dark theme'));
		stage.innerHTML = `<div class="ap-page" data-canvas="${esc(where)}">${where === 'none' ? '' : canvas()}<div class="ap-rows">${body}</div></div>`;
		// The held canvas sits under the gallery's own bar (the app has none).
		const bar = document.querySelector('.gal');
		stage.firstElementChild.style.setProperty('--ap-top', `${bar && getComputedStyle(bar).position === 'sticky' ? Math.round(bar.getBoundingClientRect().height) : 0}px`);
		stage.querySelectorAll('.ap-strip').forEach((s, i) => {
			if (at[i] !== undefined) s.scrollLeft = at[i];
			else s.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
		});
	};
	stage.addEventListener('click', (e) => {
		const b = e.target.closest('[data-ap]');
		if (!b) return;
		const name = b.dataset.ap;
		if (name === 'theme') {
			const mode = b.dataset.mode;
			setPick(mode === 'light' ? 'lightTheme' : 'darkTheme', b.dataset.value);
			// A theme for the mode the app is not in: the canvas shows it, the app stays as it is.
			peek = mode === shownMode() ? null : mode;
		} else if (name === 'oledBlack') {
			setPick('oledBlack', oled() ? 'off' : 'on');
		} else {
			setPick(name, b.dataset.value);
			if (name === 'appearance') peek = null;
		}
		wear();
		draw();
	});
	galleryBar(
		'Appearance settings (sketch)',
		[
			{ name: 'picker', label: 'themes as', options: [['strip', 'a row to scroll'], ['grid', 'a grid']], value: () => pick('picker', 'strip') },
			{ name: 'canvas', label: 'canvas', options: [['top', 'on top, held'], ['flow', 'on top, scrolls away'], ['none', 'none']], value: () => pick('canvas', 'top') },
		],
		() => draw(false),
	);
	wear();
	draw(false);
}
