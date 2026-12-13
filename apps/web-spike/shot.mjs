// Opens dist/index.html in headless Chromium at a phone viewport over the DevTools protocol (no test
// library), reports console errors, checks a few interactions, and writes screenshots to shots/.
//   node shot.mjs            → shots/okt-phone.png (+ the interaction shots)
//   CHROMIUM=/path node shot.mjs
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const shots = join(here, 'shots');
await mkdir(shots, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'web-spike-'));
const chromium = spawn(process.env.CHROMIUM ?? 'chromium', [
	'--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
]);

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
const events = [];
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
await page('Page.enable');
await page('Runtime.enable');
await page('Emulation.setDeviceMetricsOverride', { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true });
await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
await page('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });

const evaluate = async (expression) => {
	const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const shoot = async (name) => {
	const { data } = await page('Page.captureScreenshot', { format: 'png' });
	await writeFile(join(shots, name), Buffer.from(data, 'base64'));
	console.log(`wrote shots/${name}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(query) {
	await page('Page.navigate', { url: `file://${join(here, 'dist/index.html')}${query}` });
	for (let i = 0; i < 100; i++) {
		const state = await evaluate('document.documentElement.dataset.ready ?? document.documentElement.dataset.error ?? ""').catch(() => '');
		if (state === '1') return;
		if (state) throw new Error(`page reported: ${state}`);
		await sleep(100);
	}
	throw new Error('page never became ready');
}

const checks = {};
try {
	await open(process.env.QUERY ?? '');
	await sleep(400);
	// Debugging aid: EVAL='<expression>' prints its value for the loaded page and stops.
	if (process.env.EVAL) {
		console.log(await evaluate(process.env.EVAL));
		throw new Error('EVAL only');
	}
	checks.turns = await evaluate('document.querySelectorAll("[data-herdr-turn], .herdr-native-turn").length');
	checks.headings = await evaluate('[...document.querySelectorAll("#session h1, #session h2, #session h3")].map(h => h.tagName + ":" + getComputedStyle(h).fontSize).join(" ")');
	checks.icons = await evaluate('document.querySelectorAll("#session svg.svg-icon").length');
	checks.missingIcons = await evaluate('[...document.querySelectorAll("[data-missing-icon]")].map(e => e.dataset.missingIcon).join(",")');
	checks.promptBox = await evaluate('(() => { const t = document.querySelector("#session textarea"); if (!t) return "none"; const b = t.closest("[class*=prompt]"); return b.className + " radius=" + getComputedStyle(b).borderRadius; })()');
	await shoot('okt-phone.png');

	// Scroll to the top of the conversation.
	await evaluate('(() => { const s = [...document.querySelectorAll("#session *")].find(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)); if (s) s.scrollTop = 0; return !!s; })()');
	await sleep(300);
	await shoot('okt-phone-top.png');

	// Folding: open the first collapsed disclosure (the tool group).
	checks.detailsBefore = await evaluate('document.querySelectorAll("#session details[open]").length');
	checks.detailsTotal = await evaluate('document.querySelectorAll("#session details").length');
	await evaluate('(() => { const d = document.querySelector("#session details.herdr-native-tools:not([open]) > summary") ?? document.querySelector("#session details:not([open]) > summary"); d?.click(); return !!d; })()');
	await sleep(300);
	checks.detailsAfter = await evaluate('document.querySelectorAll("#session details[open]").length');
	await shoot('okt-phone-tools-open.png');

	// The prompt box: type two lines, then press Send.
	await evaluate('document.querySelector("#session textarea").focus()');
	await page('Input.insertText', { text: 'Second prompt,\nover two lines.' });
	await sleep(300);
	checks.typed = await evaluate('document.querySelector("#session textarea").value');
	await shoot('okt-phone-typing.png');
	checks.sendClicked = await evaluate('(() => { const b = [...document.querySelectorAll("#session button")].find(b => /send/i.test(b.getAttribute("aria-label") ?? b.textContent ?? "")); b?.click(); return b ? (b.getAttribute("aria-label") ?? b.textContent) : null; })()');
	await sleep(400);
	checks.afterSend = await evaluate('JSON.stringify({ value: document.querySelector("#session textarea").value, notices: [...document.querySelectorAll(".notice")].map(n => n.textContent) })');
	await shoot('okt-phone-sent.png');

	// A menu: the session bar's first picker.
	checks.menu = await evaluate('(() => { const b = document.querySelector("#session [class*=session-bar] button, #session [class*=sessionbar] button"); b?.click(); return b ? (b.getAttribute("aria-label") ?? b.textContent) : null; })()');
	await sleep(300);
	checks.menuItems = await evaluate('[...document.querySelectorAll(".menu .menu-item-title")].map(e => e.textContent).join(" | ")');
	await shoot('okt-phone-menu.png');

	// Working, as a tail: the last lines arrive one by one.
	await open('?status=working&stream=1');
	await sleep(300);
	await shoot('okt-phone-working.png');
} finally {
	const errors = events
		.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(e.params.type)))
		.map((e) => (e.method === 'Runtime.exceptionThrown' ? e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text : e.params.args.map((a) => a.value ?? a.description).join(' ')));
	console.log(JSON.stringify({ checks, errors }, null, 2));
	ws.close();
	chromium.kill();
	await sleep(200);
	await rm(profile, { recursive: true, force: true }).catch(() => {});
}
