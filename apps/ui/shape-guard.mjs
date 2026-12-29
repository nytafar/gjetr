// The shape guard (ADR-0016): draws the pages in each shape and fails on a corner that does not follow it, so a
// component, or a plugin style, that writes a capsule or a circle of its own cannot stay round in a square app.
//   square   nothing is rounded
//   crisp    nothing is rounded by more than the shape's largest step
//   soft     nothing you press, and no box you write in, is a capsule or a circle; that is the round shape
// A sign is not a corner: a state's dot and an agent's ring are circles in every shape (EXEMPT). Reads computed
// styles, so it sees what is drawn, whatever sheet set it. Run after `node build.mjs`.
//   node shape-guard.mjs [case-prefix] [--list] [--shots]      (--list: every finding, not ten a page; --shots: a picture of each)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCases } from './testing/harness.mjs';

const shell = new URL('../../fixtures/bridge/shell', import.meta.url).pathname;
const fixture = (name) => JSON.parse(readFileSync(join(shell, `${name}.json`), 'utf8'));
const PAGES = [
	['agents', 'preset=needs&open=all'],
	['agents', 'preset=space&call=1&ind=dot'],
	['workspace', 'usageDock=open&usageSide=workspace'],
	['row', 'ind=ring'],
	['row', 'ind=edge'],
	['row', 'ind=tag'],
	['topbar', 'usageBar=context&files=1'],
	['native', ''],
	['native', 'call=live&dens=compact'],
	['native', 'dens=airy'],
	['native', 'slash=1'],
	['terminal', ''],
	['settings', ''],
	['settings', 'section=appearance'],
	['settings', 'section=views'],
	['settings', 'section=notifications'],
	['settings', 'section=usage'],
	['notifications', ''],
	['usage', ''],
	['new-agent', ''],
	['agent-menu', ''],
];
// Signs; the appearance page's small drawings of a screen's state; and what is the gallery's, not the app's.
const EXEMPT = [
	'.gj-dot', '.gj-ring', "[data-ind='ring'] .gj-avatar", '.gj-n', '.gj-strip-live', '.gj-set-dot', '.gj-scale-track i', '.gj-native-loading', '.gj-use-dot', '.gj-use-ring',
	'.gj-chip-alert', '.gj-ap-ring', '.gj-ap-termbox i', '.herdr-voice-dot', '.gj-thumb', '[class^=gal-]', '[class*=" gal-"]', '.gj-ulab-home', '.gj-ulab-app', "[data-surface='widget']", 'svg *',
];
const LARGEST = { square: 0, crisp: 6 };
const list = process.argv.includes('--list');

const PROBE = (shape) => `(() => {
	const EXEMPT = ${JSON.stringify(EXEMPT.join(','))}, most = ${LARGEST[shape] ?? null};
	const PRESSED = 'button, a[href], input, textarea, select, [role=button], [role=switch], .gj-chip, .herdr-native-prompt-card';
	const out = [];
	const name = (el) => (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : el.tagName.toLowerCase());
	for (const el of document.querySelectorAll('body *')) {
		if (el.matches(EXEMPT)) continue;
		const box = el.getBoundingClientRect();
		if (!box.width || !box.height) continue;
		for (const pseudo of [null, '::before', '::after']) {
			const s = getComputedStyle(el, pseudo);
			if (s.display === 'none' || s.visibility === 'hidden' || (pseudo && (!s.content || s.content === 'none'))) continue;
			const least = Math.min(box.width, box.height);
			const r = Math.max(...['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'].map((c) => { const v = s['border' + c + 'Radius'].split(' ')[0]; return v.endsWith('%') ? (parseFloat(v) / 100) * least : parseFloat(v); }));
			if (most !== null ? r > most : !pseudo && el.matches(PRESSED) && least >= 28 && r >= least / 2 - 0.5) out.push(name(el) + (pseudo ?? '') + ' ' + r + 'px');
		}
	}
	return out;
})()`;

const cases = ['square', 'crisp', 'soft'].flatMap((shape) => PAGES.map(([page, extra]) => ({ name: `${shape} ${page}${extra ? `?${extra}` : ''}`, shape, page, extra })));

await runCases(cases, async (t, { name, shape, page, extra }) => {
	if (page === 'new-agent' || page === 'agent-menu') {
		await t.fake('fake-shell', { world: fixture('app.world'), prefs: fixture('app.prefs') });
		await t.open('workspace', 'embed=1&live=1');
		await t.until('the panel', '!!document.querySelector("[data-new-agent]")');
		if (page === 'new-agent') await t.click('[data-new-agent]');
		else await t.longPress('.gj-row[data-key^="term:"]');
		await t.until('the sheet', '!!document.querySelector(".gj-sheet")');
	} else {
		await t.open(page, new URLSearchParams({ theme: 'natt', ind: 'ring', density: 'roomy', notify: 'on', scale: '100', machine: 'all', ...Object.fromEntries(new URLSearchParams(extra)) }));
	}
	if (extra === 'slash=1') {
		await t.type('.herdr-native-prompt-box textarea', '/');
		await t.until('the list', '!!document.querySelector(".suggestion-item")');
	}
	await t.eval(`document.documentElement.dataset.shape = ${JSON.stringify(shape)}`);
	if (process.argv.includes('--shots')) await t.shot(`shape-${name.replace(/[^a-z0-9]+/gi, '-')}`);
	const seen = new Map();
	for (const f of await t.eval(PROBE(shape))) seen.set(f, (seen.get(f) ?? 0) + 1);
	if (seen.size) throw new Error([`${seen.size} corners that are not ${shape}`, ...[...seen].slice(0, list ? Infinity : 10).map(([k, n]) => `      ${k}${n > 1 ? ` (×${n})` : ''}`)].join('\n'));
});
