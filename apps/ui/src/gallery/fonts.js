// The design lab's font page (issue #44, ADR-0014): the candidates with real content, side by side, and what
// can be measured about each in this browser. It shows; it does not choose. The fonts come from
// `node apps/ui/fonts/fetch.mjs` (fonts/fonts.css, with what was fetched as `--fl-manifest`).
import { AGENTS } from './fixture.js';
import { MONO_FONTS, READ_FONTS, UI_FONTS, esc, galleryBar, pick, row } from './lib.js';

const BLANK = 'Adobe Blank';
const find = (addr) => AGENTS.find((x) => x.addr === addr);
const ROWS = ['t7', 't12', 't3', 't31', 't21'].map(find);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i));

/** The glyph groups the page checks in every font; the terminal sample uses them. */
const GROUPS = [
	['nordic', 'æøå ÆØÅ', [...'æøåÆØÅ']],
	['typo', 'quotes, dashes', [...'«»“”‘’„–—…•€']],
	['arrows', 'arrows', [...'←↑→↓↔↕↖↗↘↙⇐⇒']],
	['marks', 'agent marks', [...'●○◐◆■□▲▶▸✻✳✶✢⎿❯›✓✗✔✘⏺⏵'], 'mono'],
	['box', 'box drawing', range(0x2500, 0x257f), 'mono'],
	['blocks', 'block elements', range(0x2580, 0x259f), 'mono'],
	['braille', 'braille', range(0x2800, 0x28ff), 'mono'],
	['powerline', 'powerline', ['', '', '', '', '', '', ''], 'mono'],
];
const groupsFor = (kind) => GROUPS.filter((g) => !g[3] || g[3] === (kind === 'mono' ? 'mono' : 'ui'));

// Content ------------------------------------------------------------------------------------------
const EN =
	'The agent finished the review at 14:05 and left three notes. The ring fills as a task moves from 3/7 to 7/7. ' +
	'Look-alikes: Il1| O0 rn m, “double” and ‘single’ quotes, «guillemets», 1–9 and a dash — like this.';
const NO =
	'Agenten venter på svar: «Skal jeg slette den gamle grenen?» Blåbærsyltetøy på brødskiva før kjøretøyet går. ' +
	'ÆØÅ æøå. 92 % av øktene er ferdige – resten står i kø — “sitat” og ‘sitat’. Il1| O0 rn m.';
const CODE = [
	'// Ærlig talt: færre kolonner, 13 px.',
	'const fits = (cols: number) =>',
	'  cols !== 0 && cols <= 80;',
	"for (let i = 0; i <= n; i++) x ??= '->';",
	'type Id = `0O-1lI-${string}`; // |',
].join('\n');

// The terminal: a Claude-Code-like screen, 38 columns wide, drawn here so the boxes close.
const W = 38;
const pad = (s, n) => s + ' '.repeat(Math.max(0, n - [...s].length));
const box = (lines) => [`╭${'─'.repeat(W - 2)}╮`, ...lines.map((l) => `│${pad(l, W - 2)}│`), `╰${'─'.repeat(W - 2)}╯`];
const TERM = [
	...box([' ✻ Welcome back', '   cwd: ~/code/gjetr-live']),
	'❯ run the tests and fix what fails',
	'',
	'● Bash(npm test)',
	'  ⎿  48 passed, 2 failed (3.1 s)',
	'● Update(src/fonts.ts)',
	'  ⎿  ✓ 3 lines added  ✗ 1 removed',
	'┌──────┬──────┬────────┐',
	'│ pass │ fail │   time │',
	'├──────┼──────┼────────┤',
	'│   48 │    2 │  3.1 s │',
	'└──────┴──────┴────────┘',
	'▁▂▃▄▅▆▇█  ░▒▓█  ⠋⠙⠹⠸⠼⠴⠦⠧',
	'←↑→↓  ✓ ✗  ⏺ ⏵⏵ accept edits on',
	'  main  ~/code  0O 1lI ',
	'✻ Thinking… (esc to interrupt)',
].join('\n');

// What was fetched ---------------------------------------------------------------------------------
const hasSheet = () => !!document.querySelector('link[href="fonts/fonts.css"]');
function manifest() {
	const raw = getComputedStyle(document.documentElement).getPropertyValue('--fl-manifest').trim().replace(/^['"]|['"]$/g, '');
	if (!raw) return null;
	try {
		return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0))));
	} catch {
		return null;
	}
}

/** The candidates in the order lib.js lists them, each with what fetch.mjs says about it. */
function candidates(meta) {
	const of = (kind, family) => meta?.find((m) => m.kind === kind && m.family === family);
	return [...UI_FONTS.map(([id, family]) => ({ id, family, kind: 'ui', meta: of('ui', family) })), ...READ_FONTS.map(([id, family]) => ({ id, family, kind: 'read', meta: of('read', family) })), ...MONO_FONTS.map(([id, family]) => ({ id, family, kind: 'mono', meta: of('mono', family) }))];
}

/** The weights a face really has, and what CSS's matching gives for one it lacks. */
function weightsOf(meta) {
	const files = meta?.files ?? [];
	const ranges = files.map((f) => String(f.weight).split(' ').map(Number));
	if (ranges.some((r) => r.length === 2)) {
		const [lo, hi] = ranges.find((r) => r.length === 2);
		return { text: `variable ${lo}–${hi}`, used: (w) => Math.min(hi, Math.max(lo, w)) };
	}
	const have = ranges.map((r) => r[0]).sort((a, b) => a - b);
	const used = (w) => {
		if (have.includes(w)) return w;
		const up = have.filter((x) => x > w);
		const down = have.filter((x) => x < w).reverse();
		if (w >= 400 && w <= 500) return have.find((x) => x > w && x <= 500) ?? down[0] ?? up[0];
		return w < 400 ? (down[0] ?? up[0]) : (up[0] ?? down[0]);
	};
	const subs = [400, 500, 650].filter((w) => used(w) !== w).map((w) => `${w} → ${used(w)}`);
	return { text: `static ${have.join(', ')}${subs.length ? ` (${subs.join(', ')})` : ''}`, used };
}

const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;

// Measuring ------------------------------------------------------------------------------------------
/** Every face of a family loaded from fonts.css, and loaded; names the family on the console if not. */
async function loadFamily(family) {
	const faces = [...document.fonts].filter((f) => f.family.replace(/^["']|["']$/g, '') === family);
	if (!faces.length) {
		console.error(`fonts: no @font-face for "${family}" in fonts/fonts.css`);
		return false;
	}
	await Promise.allSettled(faces.map((f) => f.load()));
	await document.fonts.load(`16px "${family}"`);
	const bad = faces.filter((f) => f.status !== 'loaded');
	if (bad.length || !document.fonts.check(`16px "${family}"`)) {
		console.error(`fonts: "${family}" did not load (${bad.map((f) => `${f.weight}: ${f.status}`).join(', ') || 'check failed'}); the page would compare a fallback`);
		return false;
	}
	return true;
}

const ctx = document.createElement('canvas').getContext('2d');
const SIZE = 40;
/** Sets the canvas font and makes sure it took (an invalid string silently keeps the last one). */
function setFont(stack, size = SIZE, weight = 400) {
	ctx.font = '10px serif';
	ctx.font = `${weight} ${size}px ${stack}`;
	if (ctx.font === '10px serif') throw new Error(`canvas refused the font ${stack}`);
}
const width = (s) => ctx.measureText(s).width;

/**
 * Coverage: each character is measured in "<candidate>", "Adobe Blank". Adobe Blank has every code point as
 * an empty glyph with no advance, so a character the candidate lacks measures zero, and one it has does not.
 */
function measure(c) {
	const stack = `"${c.family}", "${BLANK}"`;
	setFont(stack);
	const facts = { coverage: {} };
	for (const [id, , chars] of groupsFor(c.kind)) {
		const missing = chars.filter((ch) => !(width(ch) > 0));
		facts.coverage[id] = { have: chars.length - missing.length, of: chars.length, missing };
	}
	// The font's own x-height and cap height (OS/2, read by fetch.mjs): a canvas measures ink in whole pixels.
	facts.xHeight = c.meta?.metrics?.xHeight ?? NaN;
	facts.capHeight = c.meta?.metrics?.capHeight ?? NaN;
	if (c.kind !== 'mono') {
		setFont(stack, 15);
		facts.sample = width('Agents waiting · 3 need you · 14:05');
	} else {
		const adv = width('M') / SIZE;
		facts.advance = adv;
		facts.cols13 = Math.floor(412 / (adv * 13));
		// On the grid: does each of these take exactly one cell?
		const off = [...'iM0æ─█⠋✓●✻❯⎿⏺'].filter((ch) => Math.abs(width(ch) / SIZE - adv) > 0.005 && width(ch) > 0);
		facts.offGrid = off;
	}
	return facts;
}

async function measureAll(list) {
	if (!(await loadFamily(BLANK))) return;
	setFont(`"${BLANK}"`);
	if (width('Aæ─') !== 0) console.error('fonts: Adobe Blank does not measure zero, so the coverage check is wrong');
	for (const c of list) {
		c.loaded = await loadFamily(c.family);
		if (c.loaded) c.facts = measure(c);
	}
}

// Drawing ------------------------------------------------------------------------------------------
const stackFor = (c) => `'${c.family}', ${pick('flMiss', 'blank') === 'blank' ? `'${BLANK}'` : c.kind === 'ui' ? 'system-ui, sans-serif' : c.kind === 'read' ? 'Georgia, serif' : 'ui-monospace, monospace'}`;
const isApp = (c) => pick(c.kind === 'read' ? 'prose' : c.kind, '') === c.id;

/** A character as text, or its code point where a private-use glyph would draw nothing in another font. */
const shown = (ch) => (/[\ue000-\uf8ff]/.test(ch) ? `U+${ch.codePointAt(0).toString(16).toUpperCase()}` : ch);

function coverageCells(c) {
	if (!c.facts) return '';
	return groupsFor(c.kind)
		.map(([id, label]) => {
			const g = c.facts.coverage[id];
			const full = g.have === g.of;
			const miss = g.missing.length && g.missing.length <= 24 ? ` <span class="fl-miss">missing ${esc(g.missing.map(shown).join(' '))}</span>` : '';
			return `<tr><th>${label}</th><td data-full="${full}">${g.have}/${g.of}${miss}</td></tr>`;
		})
		.join('');
}

function factsTable(c) {
	const f = c.facts;
	const w = weightsOf(c.meta);
	const files = c.meta?.files ?? [];
	const rows = [
		['version', esc(c.meta?.version ?? '?')],
		['files', `${files.map((x) => `${esc(x.file)} ${kb(x.bytes)}`).join('<br>')}${files.length > 1 ? `<br>total ${kb(files.reduce((s, x) => s + x.bytes, 0))}` : ''}`],
		['weights', esc(w.text)],
	];
	if (f) {
		rows.push(['x-height / cap', `${f.xHeight.toFixed(3)} / ${f.capHeight.toFixed(3)} em <span class="fl-miss">(OS/2)</span>`]);
		if (c.kind !== 'mono') rows.push(['sample width', `${f.sample.toFixed(1)} px <span class="fl-miss">(15 px, “Agents waiting · 3 need you · 14:05”)</span>`]);
		else {
			rows.push(['cell advance', `${f.advance.toFixed(3)} em`]);
			rows.push(['columns in 412 px', `${f.cols13} at 13 px`]);
			rows.push(['off the cell', f.offGrid.length ? esc(f.offGrid.join(' ')) : 'none of i M 0 æ ─ █ ⠋ ✓ ● ✻ ❯ ⎿ ⏺']);
		}
	}
	return `<table class="fl-facts"><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}${coverageCells(c)}</tbody></table>`;
}

function head(c) {
	return (
		`<header class="fl-head"><h3>${esc(c.family)}</h3>` +
		(isApp(c) ? '<span class="fl-app">the app’s, picked</span>' : '') +
		(c.meta ? `<a href="${esc(c.meta.home)}">${esc(c.meta.source)}</a>` : '') +
		'</header>'
	);
}

const SIZES = [['xs', 12], ['sm', 13], ['base', 15], ['lg', 17], ['xl', 20]];
function uiCard(c) {
	const size = pick('flSize', '15');
	const w = weightsOf(c.meta);
	return (
		`<article class="fl-card" data-kind="ui" data-family="${esc(c.family)}">${head(c)}` +
		`<div class="fl-face" style="--gj-font-ui: ${esc(stackFor(c))}">` +
		`<div class="gal-list" data-ind="ring" data-density="roomy">${ROWS.map((a) => row(a)).join('')}</div>` +
		'<div class="fl-block"><h4 class="gj-set-h">Appearance</h4><div class="gj-set-card">' +
		'<div class="gj-set-row" data-stack><span class="gj-set-text"><span class="gj-set-name">Theme</span><span class="gj-set-sub">Night follows the dark screen; day is for sunlight.</span></span>' +
		'<div class="gj-seg" data-inline role="group"><button aria-pressed="true">Night</button><button aria-pressed="false">Day</button><button aria-pressed="false">System</button></div></div>' +
		'<div class="gj-set-row"><span class="gj-set-text"><span class="gj-set-name">Text size</span><span class="gj-set-sub">Every size follows this.</span></span><span class="gj-set-value fl-num">100 %</span></div>' +
		'</div></div>' +
		`<div class="fl-tell" aria-label="Telltale letters">agy Rr Qq 1lI 0O æøå &amp;@ 37</div>` +
		`<div class="fl-prose" style="font-size:${size}px"><p lang="en">${esc(EN)}</p><p lang="nb">${esc(NO)}</p></div>` +
		`<ul class="fl-ramp">${SIZES.map(([t, px]) => `<li style="font-size:var(--gj-text-${t})"><span class="fl-tok">${t} ${px}</span>Agents waiting · 3 need you</li>`).join('')}</ul>` +
		`<ul class="fl-weights">${[400, 500, 650].map((wt) => `<li style="font-weight:${wt}"><span class="fl-tok">${wt}${w.used(wt) !== wt ? ` → ${w.used(wt)}` : ''}</span>Blåbær · Review 14:05 · 92 %</li>`).join('')}</ul>` +
		'<table class="fl-tab"><tbody>' +
		[['14:05', '100 %', '3/7'], ['09:41', '85 %', '12/14'], ['11:11', '7 %', '1/1'], ['20:00', '41,5 %', '10/10']].map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('') +
		'</tbody></table>' +
		`</div>${factsTable(c)}</article>`
	);
}

/** A reading font: the native view's prose (an answer with a heading, a list, emphasis and code) in the candidate. */
function readCard(c) {
	const size = pick('flSize', '15');
	return (
		`<article class="fl-card" data-kind="read" data-family="${esc(c.family)}">${head(c)}` +
		`<div class="fl-face" style="--gj-font-ui: ${esc(stackFor(c))}">` +
		'<div class="fl-tell" aria-label="Telltale letters">agy Rr Qq 1lI 0O æøå &amp;@ <em>agy fk</em></div>' +
		`<div class="fl-read" style="font-size:${size}px">` +
		'<h3>Heading sizes in the native view</h3>' +
		'<p>The session view drew every Markdown heading at the reading view’s size. On a phone that is <em>too large</em>: an <code>h1</code> took three lines, and the <strong>prose size</strong> was lost between them.</p>' +
		'<ul><li>Headings follow the prose size, one step each.</li><li>Code blocks scroll sideways <em>instead of wrapping</em>.</li><li>A long prompt folds after twelve lines (1–12 of 40).</li></ul>' +
		`<p lang="nb">${esc(NO)}</p>` +
		`<p lang="en">${esc(EN)}</p>` +
		'</div>' +
		`</div>${factsTable(c)}</article>`
	);
}

function monoCard(c) {
	const size = pick('flSize', '15');
	const term = pick('flTerm', 'all');
	const sizes = term === 'all' ? [12, 13, 14] : [Number(term)];
	return (
		`<article class="fl-card" data-kind="mono" data-family="${esc(c.family)}">${head(c)}` +
		`<div class="fl-face" style="--gj-font-mono: ${esc(stackFor(c))}">` +
		`<div class="fl-tell" style="font-family:var(--gj-font-mono)" aria-label="Telltale letters">agy Rr 1lI 0O æøå {}=&gt; *~</div>` +
		`<pre class="fl-code" style="font-size:${Math.round(Number(size) * 0.87)}px">${esc(CODE)}</pre>` +
		`<p class="fl-inline">Run <code>npm test</code>, then open <code>dist/fonts.html</code>: <code>0O 1lI rn m =&gt; !== &lt;= -&gt;</code> æøå.</p>` +
		sizes.map((px) => `<div class="fl-termcap">terminal · ${px} px</div><pre class="fl-term" style="font-size:${px}px">${esc(TERM)}</pre>`).join('') +
		`</div>${factsTable(c)}</article>`
	);
}

/** One table of every candidate's numbers; it scrolls sideways on a phone. */
function compareTable(list) {
	const cov = (c, id) => {
		const g = c.facts?.coverage[id];
		return g ? `<td data-full="${g.have === g.of}">${g.have}/${g.of}</td>` : '<td>–</td>';
	};
	const total = (c) => kb((c.meta?.files ?? []).reduce((s, x) => s + x.bytes, 0));
	const ui = list.filter((c) => c.kind !== 'mono');
	const mono = list.filter((c) => c.kind === 'mono');
	const uiGroups = groupsFor('ui');
	const monoGroups = groupsFor('mono');
	return (
		'<div class="fl-scroll"><table class="fl-compare"><thead><tr><th>UI and reading</th><th>files</th><th>weights</th><th>x-height</th><th>sample</th>' +
		uiGroups.map((g) => `<th>${g[1]}</th>`).join('') +
		'</tr></thead><tbody>' +
		ui
			.map(
				(c) =>
					`<tr><th>${esc(c.family)}</th><td>${total(c)}</td><td>${esc(weightsOf(c.meta).text)}</td><td>${c.facts ? c.facts.xHeight.toFixed(3) : '–'}</td><td>${c.facts ? `${c.facts.sample.toFixed(1)} px` : '–'}</td>` +
					uiGroups.map((g) => cov(c, g[0])).join('') +
					'</tr>',
			)
			.join('') +
		'</tbody></table></div>' +
		'<div class="fl-scroll"><table class="fl-compare"><thead><tr><th>Mono</th><th>files</th><th>weights</th><th>advance</th><th>cols @13</th>' +
		monoGroups.map((g) => `<th>${g[1]}</th>`).join('') +
		'</tr></thead><tbody>' +
		mono
			.map(
				(c) =>
					`<tr><th>${esc(c.family)}</th><td>${total(c)}</td><td>${esc(weightsOf(c.meta).text)}</td><td>${c.facts ? c.facts.advance.toFixed(3) : '–'}</td><td>${c.facts?.cols13 ?? '–'}</td>` +
					monoGroups.map((g) => cov(c, g[0])).join('') +
					'</tr>',
			)
			.join('') +
		'</tbody></table></div>'
	);
}

const METHOD =
	'Measured in this browser, after every face has loaded: each character is drawn on a canvas in the candidate with ' +
	'Adobe Blank behind it (every code point, no width), so one the candidate lacks measures zero. x-height and cap height ' +
	'are the font’s own (its OS/2 table), in em. A weight the files lack is shown with the one CSS picks instead ' +
	'(no faux bold: synthesis is off on this page). Missing glyphs: blank shows them as gaps; system fallback draws them ' +
	'as the phone would, from another font.';

const NO_FONTS = '<p class="fl-none">The fonts are not fetched. Run <code>node apps/ui/fonts/fetch.mjs</code>, then build again.</p>';

export function fontsPage(stage) {
	const list = candidates(null);
	let measured = false;
	const draw = () => {
		if (!hasSheet()) {
			stage.innerHTML = NO_FONTS;
			return;
		}
		stage.innerHTML =
			'<div class="fl-page">' +
			`<p class="fl-note">${esc(METHOD)}</p>` +
			(measured ? compareTable(list) : '<p class="fl-note" data-wait>Loading and measuring…</p>') +
			'<h2 class="fl-h">UI fonts</h2>' +
			`<div class="fl-grid">${list.filter((c) => c.kind === 'ui').map(uiCard).join('')}</div>` +
			'<h2 class="fl-h">Reading fonts (the native view’s prose)</h2>' +
			`<div class="fl-grid">${list.filter((c) => c.kind === 'read').map(readCard).join('')}</div>` +
			'<h2 class="fl-h">Mono fonts</h2>' +
			`<div class="fl-grid">${list.filter((c) => c.kind === 'mono').map(monoCard).join('')}</div>` +
			'</div>';
	};
	const none = [['', 'none (system)']];
	galleryBar(
		'Font candidates',
		[
			{ name: 'ui', label: 'app ui font', options: [...none, ...UI_FONTS], value: () => pick('ui', '') },
			{ name: 'prose', label: 'app reading font', options: [['', 'none (the ui font)'], ...READ_FONTS], value: () => pick('prose', '') },
			{ name: 'mono', label: 'app mono font', options: [...none, ...MONO_FONTS], value: () => pick('mono', '') },
			{ name: 'flSize', label: 'sample size', options: ['13', '15', '17', '20'].map((v) => [v, `${v} px`]), value: () => pick('flSize', '15') },
			{ name: 'flTerm', label: 'terminal', options: [['all', '12 · 13 · 14'], ['12', '12 px'], ['13', '13 px'], ['14', '14 px']], value: () => pick('flTerm', 'all') },
			{ name: 'flMiss', label: 'missing glyphs', options: [['blank', 'blank (gaps)'], ['system', 'system fallback']], value: () => pick('flMiss', 'blank') },
		],
		draw,
	);
	draw();
	// main.js leaves this page's ready to it: ready once the fonts have loaded and are measured.
	if (!hasSheet()) {
		document.documentElement.dataset.ready = '1';
		return;
	}
	(async () => {
		try {
			const meta = manifest();
			if (!meta) console.error('fonts: fonts/fonts.css is linked but carries no manifest (--fl-manifest); run node apps/ui/fonts/fetch.mjs again');
			for (const c of list) c.meta = meta?.find((m) => m.kind === c.kind && m.family === c.family);
			for (const c of list) if (meta && !c.meta) console.error(`fonts: "${c.family}" is not in fonts/fonts.css; run node apps/ui/fonts/fetch.mjs`);
			await document.fonts.ready;
			await measureAll(list);
			measured = true;
			draw();
		} catch (e) {
			console.error(`fonts: ${e.message}`);
		} finally {
			document.documentElement.dataset.ready = '1';
		}
	})();
}
