// The design lab's screenshots (issue #44): every alternative in dark, light and OLED black, as a board of
// the gallery's pages at a phone's width (412 px each: native view with a long session, agents, workspace,
// top bar, settings) and as the tablet frame (1280 × 800). Writes <out>/<alt>-<mode>-412.png and
// <alt>-<mode>-tablet.png, and <out>/facts.json: what fits on a screen, the WCAG contrast of each
// alternative's text and signals, the smallest control drawn, the terminal palette, and the OLED checks. The
// system itself is shot per theme and density (default-compact, melange-standard …) and in three single looks. Fails when a page logs an error, when OLED black
// still draws a shadow or a ground that is not black, or when light mode reads the OLED switch.
//   node build.mjs && node lab-shot.mjs [--out <dir>] [alt …]
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DIST, runCases, sleep } from './testing/harness.mjs';

const here = new URL('.', import.meta.url).pathname;
const args = process.argv.slice(2);
const outAt = args.indexOf('--out');
const out = outAt >= 0 ? resolve(args[outAt + 1]) : join(here, 'shots/lab');
const pickAlts = args.filter((a, i) => !a.startsWith('--') && (outAt < 0 || i !== outAt + 1));
// A name is a lab alternative (a to d, `none` is the gallery as it is), or the system itself (ADR-0016):
// a theme at a density, and three single looks. A theme is shot in the modes it has.
const E = {
	'default-compact': 'skin=default&dens=compact', 'default-standard': 'skin=default&dens=standard', 'default-airy': 'skin=default&dens=airy',
	'melange-standard': 'skin=melange&dens=standard', 'miasma-standard': 'skin=miasma&dens=standard', 'claude-standard': 'skin=claude&dens=standard', 'omarchy-standard': 'skin=omarchy&dens=standard',
	'gruvbox-material-standard': 'skin=gruvbox-material&dens=standard',
	'everforest-standard': 'skin=everforest&dens=standard',
	'srcery-standard': 'skin=srcery&dens=standard',
	'kanagawa-dragon-standard': 'skin=kanagawa-dragon&dens=standard',
	'kanagawa-wave-standard': 'skin=kanagawa-wave&dens=standard',
	'kanagawa-lotus-standard': 'skin=kanagawa-lotus&dens=standard',
	'zenburn-standard': 'skin=zenburn&dens=standard',
	'mellow-standard': 'skin=mellow&dens=standard',
	'zenbones-standard': 'skin=zenbones&dens=standard',
	'forestbones-standard': 'skin=forestbones&dens=standard',
	'kanagawabones-standard': 'skin=kanagawabones&dens=standard',
	'flexoki-standard': 'skin=flexoki&dens=standard',
	'ristretto-standard': 'skin=ristretto&dens=standard',
	'default-square': 'skin=default&dens=standard&shape=square', 'default-airy-round': 'skin=default&dens=airy&shape=round', 'default-compact-read18': 'skin=default&dens=compact&read=l',
};
// The single looks are shot in dark only.
const DARK_ONLY = ['default-square', 'default-airy-round', 'default-compact-read18'];
// Which modes a theme has: read from the built sheet, so a theme that is not there (no host palette on this
// machine) is left out.
const themesCss = await readFile(join(DIST, 'themes.css'), 'utf8');
const hasMode = (name, mode) => {
	if (!E[name]) return true;
	const skin = /skin=([a-z-]+)/.exec(E[name])[1];
	return themesCss.includes(`[data-theme='${skin}'][data-mode='${mode === 'light' ? 'light' : 'dark'}']`);
};
const ALTS = pickAlts.length ? pickAlts : ['none', 'a', 'b', 'c', 'd', ...Object.keys(E)];
const MODES = [['dark', 'theme=natt&oled=0'], ['light', 'theme=dag&oled=0'], ['oled', 'theme=natt&oled=1']];

// Run inside a board: the facts of one alternative in one mode, read from its frames.
const FACTS = `(() => {
	const doc = (name) => [...document.querySelectorAll('.lab-board iframe')].find((f) => f.src.includes('/' + name + '.html')).contentDocument;
	const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
	const probe = (d, value) => { const e = d.createElement('i'); e.style.cssText = 'position:absolute;color:' + value; d.body.append(e); const cv = d.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#000'; x.fillRect(0, 0, 1, 1); x.fillStyle = getComputedStyle(e).color; x.fillRect(0, 0, 1, 1); e.remove(); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
	const ratio = (d, fg, bg) => { const a = lum(probe(d, 'var(--gj-' + fg + ')')), b = lum(probe(d, 'var(--gj-' + bg + ')')); return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100; };
	const ag = doc('agents'), na = doc('native');
	const list = ag.querySelector('.gj-panel-list') ?? ag.body;
	const box = list.getBoundingClientRect();
	const rows = [...ag.querySelectorAll('.gj-row')].filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= ag.documentElement.clientHeight; }).length;
	const p = [...na.querySelectorAll('.herdr-native-block p')].find((e) => e.getBoundingClientRect().height > 0) ?? na.querySelector('.herdr-native-block');
	const cs = na.defaultView.getComputedStyle(p);
	const turns = na.querySelector('.herdr-native-turns');
	const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
	const shadows = [];
	// OLED black draws no shadow: every element of the five pages is checked. A spread with no blur is a ring
	// (the dot's edge against its ground), not a shadow.
	for (const d of [ag, na, doc('settings'), doc('workspace'), doc('topbar')]) for (const e of d.body.querySelectorAll('*')) { const s = d.defaultView.getComputedStyle(e).boxShadow; const blurred = s.replace(/rgba?[(][^)]*[)]/g, 'c').split(',').some((one) => !/inset/.test(one) && parseFloat(one.trim().split(/[ ]+/)[3]) > 0); if (s !== 'none' && blurred && e.getClientRects().length) shadows.push((e.className || e.tagName) + ': ' + s); }
	// The smallest thing drawn to be pressed, by its shorter side: what a hit area has to make up for.
	let small = null;
	for (const d of [ag, na, doc('settings'), doc('workspace'), doc('topbar')]) for (const e of d.body.querySelectorAll('button, summary, [role=button]')) { const b = e.getBoundingClientRect(); const m = Math.round(Math.min(b.width, b.height) * 10) / 10; if (m > 4 && (!small || m < small.size)) small = { size: m, what: String(e.className || e.tagName).split(' ')[0] }; }
	return {
		smallestControl: small,
		rowsOnScreen: rows,
		proseWidth: Math.round(p.getBoundingClientRect().width),
		proseSize: parseFloat(cs.fontSize),
		proseLine: Math.round(parseFloat(cs.lineHeight) * 10) / 10,
		proseLinesOnScreen: Math.floor(turns.clientHeight / parseFloat(cs.lineHeight)),
		grounds: { canvas: hex(probe(ag, 'var(--gj-canvas)')), surface: hex(probe(ag, 'var(--gj-surface)')), raised: hex(probe(ag, 'var(--gj-surface-raised)')), high: hex(probe(ag, 'var(--gj-surface-high)')), border: hex(probe(ag, 'var(--gj-border)')) },
		contrast: Object.fromEntries([['text', 'surface'], ['text-muted', 'surface'], ['text-faint', 'surface'], ['text', 'surface-raised'], ['text-muted', 'surface-raised'], ['text-faint', 'surface-raised'], ['text', 'surface-high'], ['text-muted', 'surface-high'], ['on-accent', 'accent'], ['accent', 'surface'], ['link', 'surface'], ['blocked', 'surface'], ['done', 'surface'], ['working', 'surface'], ['error', 'surface'], ['border', 'surface'], ['border-strong', 'surface'], ...(getComputedStyle(ag.documentElement).getPropertyValue('--gj-focus') ? [['focus', 'surface']] : [])].map(([f, b]) => [f + ' on ' + b, ratio(ag, f, b)])),
		shadows,
	};
})()`;

// Run inside a page: the terminal's palette, and each colour's contrast on its ground.
const TERMINAL = `(() => { const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const rgb = (v) => { const e = document.createElement('i'); e.style.cssText = 'position:absolute;color:' + v; document.body.append(e); const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d'); x.fillStyle = getComputedStyle(e).color; x.fillRect(0, 0, 1, 1); e.remove(); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); }; const bg = lum(rgb('var(--gj-term-bg)')); return Object.fromEntries(['term-bg', 'term-fg', 'term-cursor', ...Array.from({ length: 16 }, (_, i) => 'ansi-' + i)].map((n) => { const c = rgb('var(--gj-' + n + ')'); const l = lum(c); return [n, { hex: '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''), contrast: Math.round(((Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05)) * 100) / 100 }]; })); })()`;

/** A look in one mode: its board and its tablet frame. */
async function look(t, { name, mode, query }) {
	const problems = [];
	const alt = E[name] ? 'none' : name;
	const system = !!E[name];
	// E's axes are named in every address, so a choice left in storage by an earlier look cannot leak in.
	const q = `${query}&${['skin=default', 'dens=standard', 'shape=soft', 'read=follow', 'fx=0'].filter((d) => !(E[name] ?? '').includes(d.split('=')[0] + '=')).join('&')}${E[name] ? `&${E[name]}` : ''}`;
	// The board: the five pages, each 412 wide.
	await t.open('designs', `only=${system ? 'e' : alt === 'none' ? 'x' : alt}&alt=${alt}&${q}&board=1&lab=${name}`);
	// `only=x` draws no alternative: the board for today's gallery is put in by hand, with the same pages.
	if (alt === 'none' && !system) {
		await t.eval(`(() => { const q = '${q}'; const pages = [['native', 'rounds=12'], ['agents', 'preset=needs'], ['workspace', ''], ['topbar', 'lines=two'], ['settings', '']]; document.querySelector('.lab-wrap').innerHTML = '<div class="lab-board">' + pages.map(([p, x]) => '<figure><figcaption>' + p + '</figcaption><iframe src="' + p + '.html?embed=1&alt=none&' + q + (x ? '&' + x : '') + '"></iframe></figure>').join('') + '</div>'; })()`);
	}
	await t.until('the board', "document.querySelectorAll('.lab-board iframe').length === 5", 15000);
	await t.ready();
	await sleep(700);
	const clip = await t.eval(`(() => { const b = document.querySelector('.lab-board'); b.scrollIntoView({ block: 'start' }); const r = b.getBoundingClientRect(); return { x: Math.max(0, r.x), y: r.y + scrollY, width: Math.min(r.width, b.scrollWidth), height: r.height }; })()`);
	await t.shot(`${name}-${mode}-412`, { clip });
	const f = await t.eval(FACTS);
	if (system) f.terminal = await t.eval(TERMINAL);
	(facts[name] ??= {})[mode] = f;
	if (mode === 'oled' && (alt !== 'none' || system)) {
		if (f.shadows.length) problems.push(`draws a shadow: ${f.shadows.slice(0, 3).join(' | ')}`);
		for (const g of ['canvas', 'surface', 'raised']) if (f.grounds[g] !== '#000000') problems.push(`${g} is ${f.grounds[g]}, not black`);
	}
	// The tablet frame.
	await t.size(1280, 800);
	await t.open('tablet', `device=tablet&dockWs=1&dockAg=1&wWs=320&wAg=340&center=native&call=none&settings=closed&later=none&ui=closed&usage=off&alt=${alt}&${q}`);
	await sleep(600);
	await t.shot(`${name}-${mode}-tablet`);
	console.log(`${name}-${mode}: ${f.rowsOnScreen} rows, ${f.proseLinesOnScreen} lines of prose at ${f.proseSize}px, smallest control ${f.smallestControl?.size}px ${f.smallestControl?.what}`);
	if (problems.length) throw new Error(problems.join('\n  '));
}

/** Light mode does not read the OLED switch. */
async function lightWithoutOled(t, { name }) {
	await t.size(412, 915);
	const ground = async (oled) => {
		await t.open('agents', `embed=1&alt=${E[name] ? 'none' : name}&theme=dag&oled=${oled}&preset=needs${E[name] ? `&${E[name]}` : ''}`);
		return t.eval(`(() => { const s = getComputedStyle(document.documentElement); return ['--gj-surface', '--gj-border', '--gj-shadow', '--gj-surface-high'].map((n) => s.getPropertyValue(n)).join('|'); })()`);
	};
	if ((await ground('0')) !== (await ground('1'))) throw new Error('light mode changes with the OLED switch');
}

const facts = await readFile(join(out, 'facts.json'), 'utf8').then(JSON.parse, () => ({}));
for (const alt of ALTS) facts[alt] = {};
const cases = ALTS.flatMap((alt) => [
	...MODES.filter(([mode]) => hasMode(alt, mode) && !(DARK_ONLY.includes(alt) && mode !== 'dark')).map(([mode, query]) => ({ name: `${alt}-${mode}`, run: (t) => look(t, { name: alt, mode, query }) })),
	...(alt !== 'none' && !DARK_ONLY.includes(alt) && hasMode(alt, 'light') ? [{ name: `${alt}-light-without-oled`, run: (t) => lightWithoutOled(t, { name: alt }) }] : []),
]);
try {
	await runCases(cases, (t, c) => c.run(t), { width: 2200, height: 1100, scale: 1, mobile: false, only: '', shots: out });
} finally {
	await mkdir(out, { recursive: true });
	await writeFile(join(out, 'facts.json'), JSON.stringify(facts, null, '\t'));
}
