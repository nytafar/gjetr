// The Ink themes side by side (an e-ink reader's theme, three variants to choose from): each variant on the
// agents panel, the workspace, the top bar, the settings and a long session, at a phone's width (412) and an
// e-reader's portrait width (702 CSS px: a 10.3" 1404 × 1872 panel at density 2). Writes the shots and
// dist/ink.html, a page with every shot and a link to each page live.
//   node ink-shot.mjs [--out <dir>]      CHROMIUM=/path node ink-shot.mjs
import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const dist = join(here, 'dist');
const outArg = process.argv.indexOf('--out');
const out = outArg > 0 ? process.argv[outArg + 1] : join(here, 'shots/ink');
const STRIP_ID = 'ID';
const VARIANTS = [
	['ink-line', 'Line', 'Every surface is paper; one mid-grey hairline where two things would run together.'],
	['ink-bare', 'Bare', 'No lines: whitespace and type weight; one pale grey is the only fill (fields, code, cards).'],
	['ink-paper', 'Paper', 'A warm off-white with soft hairlines and tone, closer to a printed page.'],
];
// What an e-ink reader would set beside the theme: square corners, no motion, the large reading size.
const AXES = 'mode=light&dens=standard&shape=square&fx=0&read=l&ind=ring&lines=two&notify=on&scale=100&machine=all';
const SIZES = [['phone', 412, 915], ['ereader', 702, 936]];
const SCROLL_TOP = '(() => { const s = [...document.querySelectorAll("#session *")].find(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)); if (s) s.scrollTop = 0; })()';
const PAGES = [
	// `embed=1`: as the app loads them, without the gallery's own bar; the top bar is its own page.
	['topbar', 'topbar', '', { full: true }],
	['agents', 'agents', 'embed=1&preset=needs&open=all'],
	['workspace', 'workspace', 'embed=1'],
	// The appearance page shows what is picked there, so the variant is picked for the light mode.
	['settings', 'settings', 'embed=1&section=appearance&appearance=light&lightTheme=ID&skin=ID&theme=dag'],
	['settings-strip', 'settings', 'embed=1&section=appearance&appearance=light&lightTheme=ID&skin=ID&theme=dag', { act: 'document.querySelector(".gj-ap-strip[data-mode=light]").scrollIntoView({block: "center"}); document.querySelector(".gj-ap-strip[data-mode=light]").scrollLeft = 1e5' }],
	['native', 'native', 'embed=1&rounds=4'],
	['native-top', 'native', 'embed=1&rounds=4', { act: SCROLL_TOP }],
];

await mkdir(out, { recursive: true });
await mkdir(join(dist, 'ink'), { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'gjetr-ink-'));
const chromium = spawn(process.env.CHROMIUM ?? 'chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank']);
const wsUrl = await new Promise((resolve, reject) => {
	let err = '';
	chromium.stderr.on('data', (d) => {
		err += d;
		const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
		if (m) resolve(m[1]);
	});
	chromium.on('exit', () => reject(new Error(`chromium exited: ${err}`)));
	setTimeout(() => reject(new Error('no DevTools endpoint after 15 s')), 15000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let nextId = 0;
const waiting = new Map();
let events = [];
ws.addEventListener('message', (m) => {
	const msg = JSON.parse(m.data);
	if (msg.id && waiting.has(msg.id)) {
		const { resolve, reject } = waiting.get(msg.id);
		waiting.delete(msg.id);
		if (msg.error) reject(new Error(msg.error.message));
		else resolve(msg.result);
	} else if (msg.method) events.push(msg);
});
const send = (method, params = {}, sessionId) =>
	new Promise((resolve, reject) => {
		const id = ++nextId;
		waiting.set(id, { resolve, reject });
		ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
	});
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const page = (method, params) => send(method, params, sessionId);
const metrics = (width, height) => page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
await page('Page.enable');
await page('Runtime.enable');
await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
const evaluate = async (expression) => {
	const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const made = [];
let failed = 0;
try {
	for (const [id] of VARIANTS)
		for (const [size, w, h] of SIZES)
			for (const [name, file, query, opts = {}] of PAGES) {
				events = [];
				await metrics(w, h);
				await page('Page.navigate', { url: `file://${join(dist, `${file}.html`)}?theme=${id}&${AXES}${query ? `&${query.replaceAll(STRIP_ID, id)}` : ''}` });
				let state = '';
				for (let i = 0; i < 100 && !state; i++) {
					await sleep(100);
					state = await evaluate('document.documentElement.dataset.ready ?? document.documentElement.dataset.error ?? ""').catch(() => '');
				}
				if (state !== '1') throw new Error(`${id} ${name}: page not ready (${state || 'timeout'})`);
				await sleep(250);
				if (opts.act) await evaluate(opts.act);
				if (opts.full) await metrics(w, Math.max(h, await evaluate('Math.ceil(document.documentElement.scrollHeight)')));
				await sleep(200);
				await evaluate('document.fonts.ready.then(() => true)');
				const { data } = await page('Page.captureScreenshot', { format: 'png' });
				const file_ = `${id}-${size}-${name}.png`;
				await writeFile(join(out, file_), Buffer.from(data, 'base64'));
				await copyFile(join(out, file_), join(dist, 'ink', file_));
				made.push({ id, size, name, file: file_, url: `${file}.html?theme=${id}&${AXES}${query ? `&${query.replaceAll(STRIP_ID, id)}` : ''}` });
				const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'));
				failed += errors.length;
				console.log(`${errors.length ? 'ERROR' : 'wrote'} ${file_}`);
			}
} finally {
	ws.close();
	chromium.kill();
	await sleep(200);
	await rm(profile, { recursive: true, force: true }).catch(() => {});
}

const section = ([id, name, about]) =>
	`<section><h2>${name} <small>${id}</small></h2><p>${about}</p>` +
	SIZES.map(([size]) => `<h3>${size === 'phone' ? 'Phone, 412 px' : 'E-reader, 702 px'}</h3><div class="row">` +
		made.filter((m) => m.id === id && m.size === size).map((m) => `<figure><a href="${m.url}"><img src="ink/${m.file}" loading="lazy"></a><figcaption><a href="${m.url}">${m.name}</a></figcaption></figure>`).join('') + '</div>').join('') +
	'</section>';
await writeFile(join(dist, 'ink.html'), `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ink, three variants</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:24px;color:#000;background:#fff}h2{margin-top:48px;border-top:2px solid #000;padding-top:16px}small{font-weight:400;color:#555}.row{display:flex;gap:16px;overflow-x:auto;padding-bottom:8px}figure{margin:0;flex:none}img{width:260px;border:1px solid #999;display:block}figcaption{font-size:14px}</style>
<h1>Ink: an e-ink reader's theme, three variants</h1><p>Each page shown with square corners, no motion and the large reading size. Tap a shot for the live page; the gallery bar's "theme" row switches variant there.</p>
${VARIANTS.map(section).join('')}`);
console.log(`wrote dist/ink.html (${made.length} shots)`);
process.exit(failed ? 1 : 0);
