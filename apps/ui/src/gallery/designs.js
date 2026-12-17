// The design lab's overview (issue #44, the design pass): the design-system alternatives, each with what it
// names, its scales, what it gives and what it costs, and the gallery's real pages drawn in it. Nothing here
// is decided: the page is for choosing. `?only=a` shows one alternative, `?board=0` leaves the frames out.
import { ALTS, esc, galleryBar, pick } from './lib.js';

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
};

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
		const ids = ALTS.map(([id]) => id).filter((id) => id !== 'none' && (!only || id === only));
		stage.innerHTML =
			'<div class="lab-wrap">' +
			(only
				? ''
				: '<p class="gal-note" style="padding-inline:0">Four proposals for the design system behind the themes (issue #44). Each names the semantic tokens, sets the scales for space, radius, type and shadow, says how density works and how surfaces are told apart, and lays out the native view. All four carry the default theme in its two modes, dark (Natt) and light (Dag), and OLED black. They are alternatives, none is decided; parts can be combined. Every gallery page takes <code>?alt=a|b|c|d</code>, <code>?theme=natt|dag</code> and <code>?oled=1</code>, and the bar above switches them. Fonts are compared on <a href="fonts.html">fonts.html</a>.</p>') +
			ids
				.map((id) => {
					const a = ALT[id];
					const name = ALTS.find(([k]) => k === id)[1];
					return (
						`<section class="lab-alt" id="${id}"><h2>${esc(name)}</h2><p>${esc(a.line)}</p>` +
						`<div class="lab-cols"><div><p><b>Names</b></p><p>${esc(a.names)}</p>` +
						`<table class="lab-table">${a.scales.map(([k, v, n]) => `<tr><th>${k}</th><td>${esc(v)}</td><td>${esc(n)}</td></tr>`).join('')}</table></div>` +
						`<div><p><b>Gives</b></p><ul>${a.gives.map((g) => `<li>${esc(g)}</li>`).join('')}</ul><p><b>Costs</b></p><ul>${a.costs.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></div></div>` +
						MODES.map(([m, mq]) => `<div class="lab-links"><span>${m}</span>${PAGES.map(([p, href, q]) => `<a href="${href}?alt=${id}&${mq}${q ? `&${q}` : ''}">${p}</a>`).join('')}<a href="tablet.html?alt=${id}&${mq}">tablet</a><a href="tokens.html?alt=${id}&${mq}">tokens</a></div>`).join('') +
						(board
							? `<div class="lab-board">${PAGES.map(([p, href, q, title]) => `<figure><figcaption>${title}</figcaption><iframe loading="eager" title="${title}" src="${href}?embed=1&alt=${id}&theme=${theme}&oled=${oled}${q ? `&${q}` : ''}${fonts}"></iframe></figure>`).join('')}</div>`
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
