// The design lab's overview (issue #44, the design pass): the design-system alternatives, each with what it
// names, its scales, what it gives and what it costs, and the gallery's real pages drawn in it. Nothing here
// is decided: the page is for choosing. `?only=a` shows one alternative, `?board=0` leaves the frames out.
import { DEFAULT_THEME } from '../../../../packages/theme/src/themes.ts';
import { ALTS, BAR_AXES, esc, galleryBar, pick } from './lib.js';

const ALT = {
	a: {
		line: "Today's look on a strict 4 px grid, every value written out.",
		names: 'bg · surface-0…3 · text · text-muted · text-faint · accent · on-accent · danger · warning · success · info · border · border-strong · focus · selection',
		scales: [
			['Space', '2 · 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48', 'a step is its multiple of 4 px'],
			['Radius', '4 · 8 · 12 · 16 · 24 · pill', 'as today'],
			['Type', '11 · 12 · 13 · 15 · 17 · 20', 'as today'],
			['Shadow', 'float · sheet', 'cards have none'],
			['Density', 'two written tables', 'roomy (default) and tight'],
			['Surfaces', 'four fills', 'OLED: hairlines and a wash'],
		],
		gives: ['Least moves: most raw values already sit on this grid.', 'Every value is a literal, so the CSS, Kotlin and terminal outputs are plain tables.', 'The look that design rounds 1 to 3 settled stays.'],
		costs: ['No single knob: a theme that wants another density or radius restates every step.', 'OLED is a second expression to draw and test (fills become lines).', 'Nothing gets denser or calmer; only tidier.'],
	},
	b: {
		line: 'Lines, not fills. Dense, small corners, mono for facts: kin to the terminal beside it.',
		names: 'ground · panel · field · overlay · line · line-strong · ink · ink-muted · ink-faint · accent · on-accent · danger · warning · success · info · focus · selection',
		scales: [
			['Space', '2 · 4 · 6 · 8 · 12 · 16 · 20 · 24', 'with the half step at 6'],
			['Radius', '2 · 4 · 6 · 8 · 10', 'round only for a dot or a ring'],
			['Type', '11 · 12 · 13 · 14 · 16 · 18', 'prose at 14; facts in mono'],
			['Shadow', 'none', 'a strong line and the scrim'],
			['Density', 'tight is the default', 'roomy is the setting'],
			['Surfaces', 'two fills, two lines', 'OLED: the same, on black'],
		],
		gives: ['Most on a screen: more rows, more lines of a session.', 'OLED black is the dark mode with a black ground: no second expression.', 'No shadows to match between the web pages and Compose.', 'The native view, the lists and the terminal read as one tool.'],
		costs: ['Smaller text (14) and tighter targets: the hit areas must stay 44 px while the drawn shapes shrink.', "Furthest from the plugin's own shapes, so the most overrides while the plugin draws the native view.", 'Reads as a tool, less as an app; mono for facts depends on the mono font chosen.'],
	},
	c: {
		line: 'Reading first: larger prose, soft corners, surfaces told apart by tone and, in light, by shadow.',
		names: 'bg / on-bg · surface-0…3 / on-surface · on-surface-muted · on-surface-faint · primary / on-primary · danger / on-danger / danger-container (also warning, success, info) · outline · outline-strong · focus · selection',
		scales: [
			['Space', '2 · 4 · 8 · 12 · 20 · 24 · 28 · 40', 'a page gutter is 20'],
			['Radius', '6 · 10 · 14 · 20 · 28 · pill', ''],
			['Type', '12 · 13 · 14 · 16 · 18 · 22', 'nothing under 12; prose 17 on 1.6'],
			['Shadow', 'card · float · sheet', 'light only; dark uses tone'],
			['Density', 'roomy is the default', 'tight is the setting'],
			['Surfaces', 'tone, no lines', 'OLED: a second expression'],
		],
		gives: ['The best long read: a session is a page, the prompt a bubble, steps step back.', 'Names in pairs map straight onto Compose\'s Material colour scheme.', 'Nothing under 12 px.'],
		costs: ['Least on a screen.', 'OLED is the most work: tone and shadow both vanish on black, so every surface needs a line rule.', 'Three shadow levels have to be matched in Compose, which draws elevation its own way.', 'Most raw values move, since the larger steps are new.'],
	},
	d: {
		line: 'A few seeds and three dials; every other value is computed from them.',
		names: 'background / foreground · card · popover · muted / muted-foreground · primary / primary-foreground · secondary · destructive · border · input · ring · warning · success · info · selection · surface-1…3',
		scales: [
			['Space', 'N × unit (4 px)', 'tight 3.5 · airy 4.5'],
			['Radius', '0.4 · 0.6 · 1 · 1.4 · 2 × radius (10 px)', ''],
			['Type', 'base 15 × 1.125ⁿ', '11.9 · 13.3 · 15 · 16.9 · 19; floor 11'],
			['Shadow', 'one', 'for what floats'],
			['Density', 'the unit', 'a touch target stays 44'],
			['Surfaces', 'a mix of foreground into background, and a line', 'OLED: one seed and the mixes'],
		],
		gives: ['A theme is about ten values; following the host\'s palette (Omarchy) is the same mechanism.', 'A theme can turn density, radius and type, as the prototype\'s third theme did.', 'The names are shadcn\'s, so the React renderer maps one to one.', 'OLED is a seed and a few percentages, not a second sheet.'],
		costs: ['Values are computed: the generator must evaluate the mixes and products for Kotlin and the terminal, or the dials stop being live.', 'Fractional pixels at tight and airy (3.5, 4.5).', 'A mixed colour can miss contrast for some seeds; the contrast test then needs a per-theme override to fix it.', 'Natt\'s hand-picked surfaces become mixes: close, not identical.'],
	},
	e: {
		line: 'One system with independent axes: mode, theme, density, shape and reading. Put together from A to D after the first review, and now what the pages are built on: the theme and the axes are in the bar above, under “theme”.',
		names: 'seeds: ground · ink · accent · on-accent · tint · red · amber · green · blue. Roles, computed and open to a theme\'s own value: bg · surface-0…3 · border · border-strong · text · text-muted · text-faint · accent · on-accent · danger · warning · success · info · link · focus · selection · elev-1…3 · term-bg · term-fg · term-cursor · ansi-0…15',
		scales: [
			['Density', 'compact · standard · airy', "B's table · today's · C's; each also picks the surface role and elevation a component uses"],
			['Space', '2·4·6·8·12·16·20·24 / 2·4·8·12·16·20·24·32 / 2·4·8·12·20·24·28·40', 'per density'],
			['Type', '14 / 15 / 16 base', 'per density; 11 is the floor in compact, 12 in airy'],
			['Shape', '0.5 · 1 · 1.5 · 2 · 3 × radius', 'square 0 · crisp 2 px · soft 8 · round 12; capsules and circles in round only, dots and rings in all'],
			['Reading', 'follows density (14 · 15 · 17), or 14 · 16 · 18', "the native view's own type and measure"],
			['Surfaces', 'four roles and three elevations, always', 'compact draws lines, standard fills, airy tone and shadow; OLED lines and a wash'],
			['Motion', 'one spring, on press', 'off with reduced motion'],
			['Terminal', '16 ANSI colours from the seeds', "base16's mapping; magenta and cyan are the blue, turned"],
		],
		gives: ['The choices are separate: a dense list with large prose, or square corners on the airy table, without a new design.', 'A theme stays small (nine seeds per mode) and can still set any role by hand.', 'The roles are the same in every density, so contrast is tested per theme and mode, layout per density.', 'The terminal follows the theme: light mode gets a light terminal, OLED a black one.', 'Each density is a written table: no fractional pixels, plain output for Kotlin.'],
		costs: ['Three tables to keep, and every component needs a token per thing a density changes.', 'Colours are computed: the generator has to evaluate the mixes for Kotlin and the terminal, and a theme whose seeds mix badly needs hand-set roles.', 'Combinations multiply (3 modes × 3 densities × 3 shapes × reading): only some are drawn and checked.', "Airy is Material's direction in size and shape only; its motion and shape changes are not here.", 'Compact draws controls of 28 to 32 px: the hit area has to be made 44 px apart from the drawing.'],
	},
};

const TERM = [
	'<span data-a="8">~/code/app</span> <span data-a="4">main</span> <span data-a="3">±2</span> <span data-a="2">❯</span> git status --short',
	' <span data-a="1">M</span> apps/ui/src/styles/tokens.css',
	'<span data-a="2">A </span> apps/ui/src/styles/alts/50-e-axes.css',
	'<span data-a="1">??</span> blåbærsyltetøy.md',
	'<span data-a="8">~/code/app</span> <span data-a="2">❯</span> git diff',
	'<span data-a="15">--- a/tokens.css</span>',
	'<span data-a="6">@@ -46,2 +46,2 @@</span>',
	'<span data-a="1" data-bg="1">-\t--gj-term-bg: #0d0d0f;</span>',
	'<span data-a="2" data-bg="2">+\t--gj-term-bg: var(--gj-bg);</span>',
	'<span data-a="8">~/code/app</span> <span data-a="2">❯</span> ls',
	'<span data-a="12">apps/</span>  <span data-a="12">docs/</span>  <span data-a="10">build.sh*</span>  <span data-a="6">latest@</span>  <span data-a="5">shot.png</span>  README.md',
	'<span data-a="9">error</span>: <span data-sel>æøå ÆØÅ</span> <span data-a="3">warning</span>: 2 skipped  <span data-a="2">✓</span> 1107 passed',
	'<span data-a="4">✻</span> Looking at the shots… <span data-a="8">(1m 12s · ↑ 3.1k tokens)</span>',
	'<span data-a="8">⏺</span> <span data-a="2">Write</span>(tokens.css) <span data-a="8">⎿  Wrote 214 lines</span><span class="t-cursor"> </span>',
];
const ANSI_NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
/** The colour a CSS value computes to, as [r, g, b]. */
function rgb(value) {
	const e = document.createElement('i');
	e.style.cssText = `position:absolute;color:${value}`;
	document.body.append(e);
	const cv = document.createElement('canvas');
	cv.width = cv.height = 1;
	const x = cv.getContext('2d', { willReadFrequently: true });
	x.fillStyle = getComputedStyle(e).color;
	x.fillRect(0, 0, 1, 1);
	e.remove();
	return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3);
}
const lum = (c) => {
	const [r, g, b] = c.map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** The terminal palette as the page computes it, with each colour's WCAG contrast on the terminal's ground. */
export function termFacts() {
	const bg = lum(rgb('var(--gj-term-bg)'));
	const one = (name) => {
		const c = rgb(`var(--gj-${name})`);
		const l = lum(c);
		return { hex: '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''), contrast: Math.round(((Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05)) * 100) / 100 };
	};
	return Object.fromEntries(['term-bg', 'term-fg', 'term-cursor', ...Array.from({ length: 16 }, (_, i) => `ansi-${i}`)].map((n) => [n, one(n)]));
}
function termPreview() {
		const f = termFacts();
	return (
		'<p><b>Terminal palette</b>, computed from the theme. The number is the contrast on the terminal\'s ground.</p>' +
		`<pre class="lab-term">${TERM.join('\n')}</pre>` +
		`<div class="lab-ansi">${Array.from({ length: 16 }, (_, i) => `<span style="color:var(--gj-ansi-${i})" title="${f[`ansi-${i}`].hex}">${i < 8 ? ANSI_NAMES[i] : 'br.' + ANSI_NAMES[i - 8].slice(0, 3)}<br>${f[`ansi-${i}`].contrast}</span>`).join('')}</div>`
	);
}

const PAGES = [
	['native', 'native.html', 'rounds=12', 'native view, a long session'],
	['agents', 'agents.html', 'preset=needs', 'agents panel'],
	['workspace', 'workspace.html', '', 'workspace panel'],
	['topbar', 'topbar.html', 'lines=two', 'top bar and voice strip'],
	['settings', 'settings.html', '', 'settings'],
];
const MODES = [['dark', 'theme=natt&oled=0'], ['light', 'theme=dag&oled=0'], ['oled', 'theme=natt&oled=1']];

export function designsPage(stage) {
	const draw = () => {
		const only = pick('only', '');
		// The frames are five live pages per alternative: on by default only where there is room for them.
		const board = pick('board', innerWidth >= 900 ? '1' : '0') === '1';
		const theme = pick('theme', 'natt') === 'dag' ? 'dag' : 'natt';
		const oled = pick('oled', '0');
		const fonts = ['ui', 'mono'].map((k) => (pick(k, '') ? `&${k}=${pick(k, '')}` : '')).join('');
		// E is what the first review led to, so it comes first; A to D are what it was put together from.
		const ids = ['e', ...ALTS.map(([id]) => id).filter((id) => id !== 'none')].filter((id) => !only || id === only);
		const axes = `&skin=${pick('skin', DEFAULT_THEME)}` + BAR_AXES.map(({ name, value }) => `&${name}=${value()}`).join('');
		stage.innerHTML =
			'<div class="lab-wrap">' +
			(only
				? ''
				: '<p class="gal-note" style="padding-inline:0">Proposals for the design system behind the themes (issue #44). E is one system with independent axes, put together from A to D after the first review; A to D follow as they were. Each names the semantic tokens, sets the scales for space, radius, type and shadow, says how density works and how surfaces are told apart, and lays out the native view. All carry the default theme in its two modes, dark (Natt) and light (Dag), and OLED black. They are alternatives, none is decided; parts can be combined. Every gallery page takes <code>?alt=a|b|c|d|e</code>, <code>?theme=natt|dag</code> and <code>?oled=1</code> (E also <code>?dens=compact|standard|airy</code>, <code>?shape=square|soft|round</code>, <code>?read=s|m|l</code>), and the bar above switches them. Fonts are compared on <a href="fonts.html">fonts.html</a>.</p>') +
			ids
				.map((id) => {
					const a = ALT[id];
					const name = id === 'e' ? 'The system: themes and axes (ADR-0016)' : ALTS.find(([k]) => k === id)[1];
					return (
						`<section class="lab-alt" id="${id}"><h2>${esc(name)}</h2><p>${esc(a.line)}</p>` +
						`<div class="lab-cols"><div><p><b>Names</b></p><p>${esc(a.names)}</p>` +
						`<table class="lab-table">${a.scales.map(([k, v, n]) => `<tr><th>${k}</th><td>${esc(v)}</td><td>${esc(n)}</td></tr>`).join('')}</table></div>` +
						`<div><p><b>Gives</b></p><ul>${a.gives.map((g) => `<li>${esc(g)}</li>`).join('')}</ul><p><b>Costs</b></p><ul>${a.costs.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></div></div>` +
						(id === 'e'
							? termPreview() +
								['compact', 'standard', 'airy'].map((d) => MODES.map(([m, mq]) => `<div class="lab-links"><span>${d.slice(0, 4)} ${m}</span>${PAGES.map(([p, href, q]) => `<a href="${href}?alt=none&dens=${d}&${mq}${q ? `&${q}` : ''}">${p}</a>`).join('')}<a href="terminal.html?alt=none&dens=${d}&${mq}">terminal</a><a href="tablet.html?alt=none&dens=${d}&${mq}">tablet</a></div>`).join('')).join('')
							: MODES.map(([m, mq]) => `<div class="lab-links"><span>${m}</span>${PAGES.map(([p, href, q]) => `<a href="${href}?alt=${id}&${mq}${q ? `&${q}` : ''}">${p}</a>`).join('')}<a href="tablet.html?alt=${id}&${mq}">tablet</a><a href="tokens.html?alt=${id}&${mq}">tokens</a></div>`).join('')) +
						(board
							? `<div class="lab-board">${PAGES.map(([p, href, q, title]) => `<figure><figcaption>${title}</figcaption><iframe loading="eager" title="${title}" src="${href}?embed=1&alt=${id === 'e' ? 'none' : id}&theme=${theme}&oled=${oled}${q ? `&${q}` : ''}${fonts}${id === 'e' ? axes : ''}"></iframe></figure>`).join('')}</div>`
							: '') +
						'</section>'
					);
				})
				.join('') +
			'</div>';
	};
	galleryBar('Design system alternatives', [], draw);
	draw();
}
