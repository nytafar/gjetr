// Screenshots of the tablet mock-up (tablet.html, design round 3) at the tablet's size, 1000 × 600 landscape
// and 600 × 1000 portrait, into shots/13-tablet-*.png. Needs a build first (node build.mjs).
//   node tablet-shot.mjs [name-prefix]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const dist = join(here, 'dist');
const only = process.argv[2] ?? '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json' };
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
const base = `http://127.0.0.1:${server.address().port}/tablet.html`;

const D = { device: 'tablet', dockWs: '1', dockAg: '1', wWs: '320', wAg: '340', center: 'native', call: 'none', settings: 'closed', later: 'none', second: 'agent', ws: '0.5', theme: 'natt', ui: 'closed', usage: 'off' };
// Every choice is named, so a shot never depends on what was last picked; the shot's own query wins.
const q = (over) => new URLSearchParams({ ...D, ...Object.fromEntries(new URLSearchParams(over)) }).toString();
const PHONE_LAND = { width: 832, height: 384 };
const PHONE_PORT = { width: 384, height: 832 };
// name, query, a script run before the shot, the window
const LIST = [
	// Decided (#10): docking each panel on its own, resizing, the two calls, two-tier settings.
	['dock-both', ''],
	// Usage (design 10): at the foot of a docked panel, or in the top bar.
	['usage-foot-line', 'usage=line'],
	['usage-foot-open', 'usage=open'],
	['usage-agents-foot', 'usage=agents'],
	['usage-top', 'usage=top'],
	['dock-left', 'dockAg=0'],
	['dock-right', 'dockWs=0'],
	['dock-none', 'dockWs=0&dockAg=0'],
	['dock-none-open', 'dockWs=0&dockAg=0', 'document.querySelector(".tb-grip[data-side=agents]").click()'],
	['dock-both-terminal', 'center=terminal'],
	['dock-both-wide', 'wWs=460&wAg=420'],
	['call-agent', 'call=agent'],
	['call-chief', 'call=chief'],
	['call-chief-no-dock', 'call=chief&dockAg=0'],
	['settings', 'settings=open'],
	['settings-section', 'settings=open', 'document.querySelector(".tb-set-if").contentDocument.querySelectorAll("[data-section]")[3].click()'],
	['pin-agents', 'dockAg=0', 'document.querySelector(".tb-grip[data-side=agents]").click()'],
	['day', 'theme=dag&call=chief'],
	['switcher', 'ui=open'],
	['phone-land-both', 'device=phone-land', '', PHONE_LAND],
	['phone-land-left', 'device=phone-land&dockAg=0', '', PHONE_LAND],
	['phone-land-chief', 'device=phone-land&call=chief', '', PHONE_LAND],
	['phone-land-settings', 'device=phone-land&settings=open', '', PHONE_LAND],
	['phone-port', 'device=phone-port', '', PHONE_PORT],
	['phone-port-settings', 'device=phone-port&settings=open', '', PHONE_PORT],
	['phone-port-settings-section', 'device=phone-port&settings=open', 'document.querySelector(".tb-set-if").contentDocument.querySelectorAll("[data-section]")[1].click()', PHONE_PORT],
	['tablet-portrait', '', '', { width: 600, height: 1000 }],
	['tablet-portrait-agents-last', 'last=agents', '', { width: 600, height: 1000 }],
	['tablet-portrait-chief', 'last=agents&call=chief', '', { width: 600, height: 1000 }],
	// Alternatives not chosen, kept in the mock.
	['alt-call-full', 'call=full'],
	['alt-call-left-dock', 'call=dock'],
	['alt-settings-column', 'settings=column'],
	['alt-settings-narrow', 'settings=narrow'],
	['alt-settings-sheet', 'settings=sheet'],
	// Later: kept for the next round.
	['later-rails', 'later=rails'],
	['later-tabs', 'later=tabs'],
	['later-split', 'later=split'],
	['later-split-chief-call', 'later=split&call=chief'],
	['later-split-same', 'later=split&second=term'],
];

let failed = 0;
for (const [name, query, act = '', size = { width: 1000, height: 600 }] of LIST) {
	if (only && !name.startsWith(only)) continue;
	const { page, evaluate, errors, close } = await openChromium(size);
	await page('Page.navigate', { url: `${base}?${q(query)}` });
	await sleep(2500);
	if (act) {
		await evaluate(act);
		await sleep(900);
	}
	await evaluate('document.fonts.ready.then(() => true)');
	const { data } = await page('Page.captureScreenshot', { format: 'png' });
	const file = join(here, 'shots', `13-tablet-${name}.png`);
	await (await import('node:fs/promises')).writeFile(file, Buffer.from(data, 'base64'));
	const errs = errors();
	if (errs.length) {
		failed++;
		console.log(`${name}: ${errs.join(' | ')}`);
	} else console.log(`${name}: ok`);
	await close();
}
server.close();
process.exit(failed ? 1 : 0);
