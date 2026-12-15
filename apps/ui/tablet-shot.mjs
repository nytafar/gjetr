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

const D = { ui: 'closed', center: 'native', call: 'off', settings: 'closed', theme: 'natt', wl: '320', wr: '340', ws: '0.5', second: 'agent' };
// Every choice is named, so a shot never depends on what was last picked; the shot's own query wins.
const q = (over) => new URLSearchParams({ ...D, ...Object.fromEntries(new URLSearchParams(over)) }).toString();
const LIST = [
	['overlay', 'layout=overlay'],
	['overlay-open', 'layout=overlay', 'document.querySelector(".tb-grip[data-side=r]").click()'],
	['dock-left', 'layout=dock-l'],
	['dock-both', 'layout=dock-lr'],
	['dock-both-narrow', 'layout=dock-lr&wl=280&wr=280'],
	['dock-both-terminal', 'layout=dock-lr&center=terminal'],
	['dock-left-rail-right', 'layout=dock-lr&wr=72'],
	['rails', 'layout=rail'],
	['rails-open', 'layout=rail', 'document.querySelector(".tb-rail-ag").click()'],
	['one-sidebar', 'layout=tabs'],
	['split', 'layout=split'],
	['split-same', 'layout=split&second=term'],
	['call-pane', 'layout=dock-lr&call=pane'],
	['call-full', 'layout=dock-lr&call=full'],
	['call-dock', 'layout=dock-lr&call=dock'],
	['call-dock-rails', 'layout=rail&call=dock'],
	['settings-column', 'layout=dock-lr&settings=column'],
	['settings-narrow', 'layout=dock-lr&settings=narrow'],
	['settings-two', 'layout=dock-lr&settings=two'],
	['settings-sheet', 'layout=dock-lr&settings=sheet'],
	['switcher', 'layout=dock-lr&ui=open'],
	['dock-both-day', 'layout=dock-lr&theme=dag'],
	['portrait-dock-left', 'layout=dock-l', '', { width: 600, height: 1000 }],
	['portrait-rails', 'layout=rail', '', { width: 600, height: 1000 }],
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
