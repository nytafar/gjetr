// The design lab's screenshots (issue #44): every alternative in dark, light and OLED black, as a board of
// the gallery's pages at a phone's width (412 px each: native view with a long session, agents, workspace,
// top bar, settings) and as the tablet frame (1280 × 800). Writes <out>/<alt>-<mode>-412.png and
// <alt>-<mode>-tablet.png, and <out>/facts.json: what fits on a screen, the WCAG contrast of each
// alternative's text and signals, the smallest control drawn, the terminal palette, and the OLED checks. The
// system itself is shot per theme and density (default-compact, melange-standard …) and in three single looks. Fails when a page logs an error, when OLED black
// still draws a shadow or a ground that is not black, or when light mode reads the OLED switch.
//   node build.mjs && node lab-shot.mjs [--out <dir>] [alt …]
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const dist = join(here, 'dist');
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
const themesCss = await readFile(join(dist, 'themes.css'), 'utf8');
const hasMode = (name, mode) => {
	if (!E[name]) return true;
	const skin = /skin=([a-z-]+)/.exec(E[name])[1];
	return themesCss.includes(`[data-theme='${skin}'][data-mode='${mode === 'light' ? 'light' : 'dark'}']`);
};
const ALTS = pickAlts.length ? pickAlts : ['none', 'a', 'b', 'c', 'd', ...Object.keys(E)];
const MODES = [['dark', 'theme=natt&oled=0'], ['light', 'theme=dag&oled=0'], ['oled', 'theme=natt&oled=1']];
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

const server = createServer(async (req, res) => {
	try {
		const path = join(dist, new URL(req.url, 'http://x').pathname);
		const body = await readFile(path);
		res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
	} catch {
		res.writeHead(404).end();
	}
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(out, { recursive: true });

const c = await openChromium({ width: 2200, height: 1100 });
const size = (width, height) => c.page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const shoot = async (file, clip) => {
	const { data } = await c.page('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
	await writeFile(join(out, file), Buffer.from(data, 'base64'));
};
const framesReady = (sel) => `[...document.querySelectorAll('${sel}')].every((f) => { try { const d = f.contentDocument.documentElement; return f.contentDocument.readyState === 'complete' && (d.dataset.ready === '1' || !!d.dataset.error); } catch { return false; } })`;
const waitFor = async (expr, what) => {
	for (let i = 0; i < 150; i++) {
		if (await c.evaluate(expr).catch(() => false)) return;
		await sleep(100);
	}
	throw new Error(`timeout: ${what}`);
};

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

let facts = {};
try {
	facts = JSON.parse(await readFile(join(out, 'facts.json'), 'utf8'));
} catch {
	/* first run */
}
let failed = 0;
const fail = (msg) => {
	failed++;
	console.log(`FAIL  ${msg}`);
};
try {
	for (const name of ALTS) {
		facts[name] = {};
		const alt = E[name] ? 'none' : name;
		const system = !!E[name];
		for (const [mode, mq0] of MODES) {
			if ((DARK_ONLY.includes(name) && mode !== 'dark') || !hasMode(name, mode)) continue;
			// E's axes are named in every address, so a choice left in storage by an earlier look cannot leak in.
			const mq = `${mq0}&${['skin=default', 'dens=standard', 'shape=soft', 'read=follow', 'fx=0'].filter((d) => !(E[name] ?? '').includes(d.split('=')[0] + '=')).join('&')}${E[name] ? `&${E[name]}` : ''}`;
			// The board: the five pages, each 412 wide.
			await size(2200, 1100);
			await c.page('Page.navigate', { url: `${base}/designs.html?only=${system ? 'e' : alt === 'none' ? 'x' : alt}&alt=${alt}&${mq}&board=1&lab=${name}` });
			await sleep(300);
			// `only=x` draws no alternative: the board for today's gallery is put in by hand, with the same pages.
			if (alt === 'none' && !system) {
				await c.evaluate(`(() => { const q = '${mq}'; const pages = [['native', 'rounds=12'], ['agents', 'preset=needs'], ['workspace', ''], ['topbar', 'lines=two'], ['settings', '']]; document.querySelector('.lab-wrap').innerHTML = '<div class="lab-board">' + pages.map(([p, x]) => '<figure><figcaption>' + p + '</figcaption><iframe src="' + p + '.html?embed=1&alt=none&' + q + (x ? '&' + x : '') + '"></iframe></figure>').join('') + '</div>'; })()`);
			}
			await waitFor(`document.querySelectorAll('.lab-board iframe').length === 5 && ${framesReady('.lab-board iframe')}`, `${alt} ${mode} board`);
			await sleep(700);
			const clip = await c.evaluate(`(() => { const b = document.querySelector('.lab-board'); b.scrollIntoView({ block: 'start' }); const r = b.getBoundingClientRect(); return { x: Math.max(0, r.x), y: r.y + scrollY, width: Math.min(r.width, b.scrollWidth), height: r.height }; })()`);
			await shoot(`${name}-${mode}-412.png`, clip);
			const f = await c.evaluate(FACTS);
			if (system) f.terminal = await c.evaluate(`(() => { const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; }; const rgb = (v) => { const e = document.createElement('i'); e.style.cssText = 'position:absolute;color:' + v; document.body.append(e); const cv = document.createElement('canvas'); cv.width = cv.height = 1; const x = cv.getContext('2d'); x.fillStyle = getComputedStyle(e).color; x.fillRect(0, 0, 1, 1); e.remove(); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); }; const bg = lum(rgb('var(--gj-term-bg)')); return Object.fromEntries(['term-bg', 'term-fg', 'term-cursor', ...Array.from({ length: 16 }, (_, i) => 'ansi-' + i)].map((n) => { const c = rgb('var(--gj-' + n + ')'); const l = lum(c); return [n, { hex: '#' + c.map((v) => v.toString(16).padStart(2, '0')).join(''), contrast: Math.round(((Math.max(l, bg) + 0.05) / (Math.min(l, bg) + 0.05)) * 100) / 100 }]; })); })()`);
			facts[name][mode] = f;
			if (mode === 'oled' && (alt !== 'none' || system)) {
				if (f.shadows.length) fail(`${name} oled draws a shadow: ${f.shadows.slice(0, 3).join(' | ')}`);
				for (const g of ['canvas', 'surface', 'raised']) if (f.grounds[g] !== '#000000') fail(`${name} oled: ${g} is ${f.grounds[g]}, not black`);
			}
			// The tablet frame.
			await size(1280, 800);
			await c.page('Page.navigate', { url: `${base}/tablet.html?device=tablet&dockWs=1&dockAg=1&wWs=320&wAg=340&center=native&call=none&settings=closed&later=none&ui=closed&usage=off&alt=${alt}&${mq}` });
			await waitFor(`document.querySelectorAll('iframe').length > 0 && ${framesReady('iframe')}`, `${alt} ${mode} tablet`);
			await sleep(600);
			await shoot(`${name}-${mode}-tablet.png`);
			const errors = c.errors();
			if (errors.length) fail(`${name} ${mode}: ${errors.join(' | ')}`);
			console.log(`wrote ${name}-${mode}-412.png, ${name}-${mode}-tablet.png  (${f.rowsOnScreen} rows, ${f.proseLinesOnScreen} lines of prose at ${f.proseSize}px, smallest control ${f.smallestControl?.size}px ${f.smallestControl?.what})`);
		}
		// Light mode does not read the OLED switch.
		if ((alt !== 'none' || system) && !DARK_ONLY.includes(name) && hasMode(name, 'light')) {
			await size(412, 915);
			const ground = async (oled) => {
				await c.page('Page.navigate', { url: `${base}/agents.html?embed=1&alt=${alt}&theme=dag&oled=${oled}&preset=needs${E[name] ? `&${E[name]}` : ''}` });
				await waitFor(`document.documentElement.dataset.ready === '1'`, `${alt} light`);
				return c.evaluate(`(() => { const s = getComputedStyle(document.documentElement); return ['--gj-surface', '--gj-border', '--gj-shadow', '--gj-surface-high'].map((n) => s.getPropertyValue(n)).join('|'); })()`);
			};
			if ((await ground('0')) !== (await ground('1'))) fail(`${name}: light mode changes with the OLED switch`);
		}
	}
} finally {
	await writeFile(join(out, 'facts.json'), JSON.stringify(facts, null, '\t'));
	await c.close();
	server.close();
}
process.exit(failed ? 1 : 0);
