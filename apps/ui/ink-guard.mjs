// The ink guard (ADR-0020): renders the gallery's pages on the ink display with each Ink theme and fails on any
// colour that is not a grey, any shadow (a box-shadow with an offset or a blur, a text-shadow, a drop-shadow) and
// any see-through wash of a fill, so a component that writes its own colour, a plugin style or an SVG fill cannot
// bring colour, depth or a grey field back to an e-ink screen unnoticed. A ring (a shadow with only a spread) is
// an edge, and stays. Reads computed styles, so it sees what is drawn, whatever
// sheet or inline style set it. Run after `node build.mjs`.
//   node ink-guard.mjs              CHROMIUM=/path node ink-guard.mjs        --list: every finding, not ten a page
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const THEMES = ['ink-bare', 'ink-line'];
// The pages an ink reader shows, at a phone's width and at an e-reader's (landscape, both panels).
const PAGES = [
	['agents', 'preset=needs&open=all'],
	['agents', 'preset=space&call=1'],
	['workspace', ''],
	['row', ''],
	['row', 'ind=dot'],
	['row', 'ind=edge'],
	['row', 'ind=tag'],
	['topbar', ''],
	['settings', 'appearance=light'],
	['settings', 'appearance=light&tier=appearance'],
	['native', ''],
	['notifications', ''],
	['usage', ''],
	['tablet', ''],
	// Zen (axes.css `data-zen`) on the ink display: what it puts away must not uncover a colour, a shadow or a wash.
	['agents', 'preset=needs&open=all&zen=on'],
	['workspace', 'zen=on'],
	['native', 'zen=on'],
	['settings', 'appearance=light&tier=appearance&zen=on'],
];
const WIDTHS = [412, 936];
// What may keep its colour on ink: the terminal's own sixteen (ADR-0020 keeps dark hues there), pictures, the
// appearance page's small screens of the other themes (each is a theme to pick, drawn in its own colours), and
// what is the gallery's and not the app's: its notes, and the phone's home screen behind the widget.
const EXEMPT = ['.gj-term', '.gj-ap-term', '.herdr-term', 'canvas', 'img', 'video', '.gj-ansi', '[data-ansi]', '.gj-ap-mini', '.gal-note', '.gj-ulab-home'];
const list = process.argv.includes('--list');

// In the page: every drawn element's colours that are not a grey (channels apart by more than 3 of 255).
const PROBE = `(() => {
	const EXEMPT = ${JSON.stringify(EXEMPT)};
	const out = [];
	const ctx = document.createElement('canvas').getContext('2d');
	const rgba = (c) => {
		if (!c || c === 'none' || c === 'transparent') return null;
		ctx.fillStyle = '#010203';
		ctx.fillStyle = c;
		const v = ctx.fillStyle;
		if (v === '#010203' && c.replace(/\\s/g, '') !== 'rgb(1,2,3)') return null;
		const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(v);
		if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16), 1];
		const r = /rgba?\\(([^)]+)\\)/.exec(v);
		if (!r) return null;
		const p = r[1].split(',').map((x) => parseFloat(x));
		return [p[0], p[1], p[2], p[3] ?? 1];
	};
	const colours = (s) => (s.match(/(rgba?|color|oklch|oklab|lab|lch|hsla?)\\([^()]*(\\([^()]*\\)[^()]*)*\\)|#[0-9a-f]{3,8}\\b/gi) ?? []);
	const name = (el) => (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '') || el.tagName.toLowerCase();
	for (const el of document.querySelectorAll('body *')) {
		if (EXEMPT.some((x) => el.closest(x))) continue;
		const s = getComputedStyle(el);
		if (s.display === 'none' || s.visibility === 'hidden' || +s.opacity === 0) continue;
		const box = el.getBoundingClientRect();
		if (box.width === 0 || box.height === 0) continue;
		const props = ['color', 'background-color', 'fill', 'stroke', 'box-shadow', 'background-image', 'text-decoration-color', 'caret-color'];
		for (const side of ['top', 'right', 'bottom', 'left']) if (parseFloat(s['border-' + side + '-width']) > 0 && s['border-' + side + '-style'] !== 'none') props.push('border-' + side + '-color');
		if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) props.push('outline-color');
		for (const p of props) {
			const v = s.getPropertyValue(p);
			if (!v || v === 'none') continue;
			if (p === 'color' && !el.childNodes.length) continue;
			if ((p === 'fill' || p === 'stroke') && !(el instanceof SVGElement)) continue;
			for (const c of colours(v)) {
				const x = rgba(c);
				if (!x || x[3] === 0) continue;
				if (Math.max(x[0], x[1], x[2]) - Math.min(x[0], x[1], x[2]) > 3) out.push({ el: name(el), prop: p, value: c });
			}
		}
		for (const layer of s.boxShadow === 'none' ? [] : s.boxShadow.split(/,(?![^(]*\\))/)) {
			const n = layer.replace(/(rgba?|color|oklch|oklab|lab|lch|hsla?)\\([^)]*\\)|#[0-9a-f]{3,8}\\b|inset/gi, '').trim().split(/\\s+/).map(parseFloat);
			if (n.slice(0, 3).some((x) => x)) out.push({ el: name(el), prop: 'box-shadow', value: 'a shadow: ' + layer.trim() });
		}
		if (s.textShadow !== 'none') out.push({ el: name(el), prop: 'text-shadow', value: s.textShadow });
		if (/drop-shadow/.test(s.filter)) out.push({ el: name(el), prop: 'filter', value: s.filter });
		const fill = rgba(s.backgroundColor);
		if (fill && fill[3] > 0 && fill[3] < 1) out.push({ el: name(el), prop: 'background-color', value: 'a wash: ' + s.backgroundColor });
		for (const pseudo of ['::before', '::after']) {
			const ps = getComputedStyle(el, pseudo);
			if (!ps.content || ps.content === 'none' || ps.display === 'none') continue;
			for (const p of ['color', 'background-color', 'box-shadow', 'border-top-color']) {
				if (p === 'border-top-color' && !(parseFloat(ps.borderTopWidth) > 0)) continue;
				for (const c of colours(ps.getPropertyValue(p))) {
					const x = rgba(c);
					if (!x || x[3] === 0) continue;
					if (Math.max(x[0], x[1], x[2]) - Math.min(x[0], x[1], x[2]) > 3) out.push({ el: name(el) + pseudo, prop: p, value: c });
				}
			}
		}
	}
	return out;
})()`;

let failed = 0;
for (const width of WIDTHS) {
	const { page, evaluate, errors, close } = await openChromium({ width, height: width === 412 ? 915 : 702 });
	try {
		for (const theme of THEMES) {
			for (const [file, extra] of PAGES) {
				if (!existsSync(join(here, `dist/${file}.html`))) continue;
				const query = new URLSearchParams({ theme: 'dag', skin: theme, lightTheme: theme, displayAxis: 'ink', display: 'ink', ind: 'ring', density: 'roomy', notify: 'on', scale: '100', machine: 'all', ...Object.fromEntries(new URLSearchParams(extra)) });
				await page('Page.navigate', { url: `file://${join(here, `dist/${file}.html`)}?${query}` });
				await sleep(700);
				const display = await evaluate('document.documentElement.dataset.display ?? ""');
				const found = await evaluate(PROBE);
				const label = `${theme} ${width}px ${file}${extra ? `?${extra}` : ''}`;
				if (extra.includes('zen=on') && (await evaluate('document.documentElement.dataset.zen ?? ""')) !== 'on') {
					console.log(`FAIL  ${label}: the page is not in zen`);
					failed++;
					continue;
				}
				if (display !== 'ink') {
					console.log(`FAIL  ${label}: the page is not on the ink display`);
					failed++;
					continue;
				}
				const seen = new Map();
				for (const f of found) {
					const k = `${f.el} ${f.prop} ${f.value}`;
					seen.set(k, (seen.get(k) ?? 0) + 1);
				}
				if (!seen.size) {
					console.log(`ok    ${label}`);
				} else {
					failed++;
					console.log(`FAIL  ${label}: ${seen.size} colours`);
					[...seen].slice(0, list ? Infinity : 10).forEach(([k, n]) => console.log(`        ${k}${n > 1 ? ` (×${n})` : ''}`));
				}
				for (const e of errors()) console.log(`        console: ${e}`);
			}
		}
	} finally {
		await close();
	}
}
if (failed) {
	console.log(`\n${failed} page(s) draw colour, a shadow or a wash on the ink display`);
	process.exit(1);
}
console.log('\nno colour, shadow or wash on the ink display');
