// Screenshots of every gallery page and variant at a phone viewport (412 × 915), into shots/. Drives
// headless Chromium over the DevTools protocol (no test library) and fails on any console error.
//   node shot.mjs [name-prefix]      CHROMIUM=/path node shot.mjs
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = new URL('.', import.meta.url).pathname;
const shots = join(here, 'shots');
const only = process.argv[2] ?? '';
const W = 412;
const H = 915;

// name, page, query, options: full (the whole page, not one screen), act (a script run before the shot)
const SCROLL_TOP = '(() => { const s = [...document.querySelectorAll("#session *")].find(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)); if (s) s.scrollTop = 0; })()';
const LIST = [
	['01-index', 'index', '', { full: true }],
	['02-tokens-natt', 'tokens', '', { full: true }],
	['02-tokens-dag', 'tokens', 'theme=dag', { full: true }],
	...['ring', 'dot', 'edge', 'tag'].flatMap((ind) => ['roomy', 'tight'].map((density) => [`03-row-${ind}-${density}`, 'row', `ind=${ind}&density=${density}`, { full: true }])),
	['03-row-ring-roomy-dag', 'row', 'ind=ring&density=roomy&theme=dag', { full: true }],
	['04-agents-A-needs', 'agents', 'v=A&preset=needs&ind=ring&density=roomy'],
	['04-agents-A-space', 'agents', 'v=A&preset=space&ind=ring&density=roomy'],
	['04-agents-A-machine', 'agents', 'v=A&preset=machine&ind=ring&density=roomy'],
	['04-agents-A-recent', 'agents', 'v=A&preset=recent&ind=ring&density=roomy'],
	['04-agents-A-needs-tight', 'agents', 'v=A&preset=needs&ind=ring&density=tight&open=all'],
	['04-agents-A-needs-dot', 'agents', 'v=A&preset=needs&ind=dot&density=roomy'],
	['04-agents-A-needs-edge', 'agents', 'v=A&preset=needs&ind=edge&density=roomy'],
	['04-agents-A-needs-tag', 'agents', 'v=A&preset=needs&ind=tag&density=roomy'],
	['04-agents-A-one-machine', 'agents', 'v=A&preset=space&machines=1&ind=ring&density=roomy'],
	['04-agents-A-machine-mac', 'agents', 'v=A&preset=space&machine=mac&ind=ring&density=roomy'],
	['04-agents-A-needs-dag', 'agents', 'v=A&preset=needs&ind=ring&density=roomy&theme=dag'],
	['04-agents-B-space', 'agents', 'v=B&group=space&sort=attention&ind=ring&density=roomy'],
	['04-agents-B-sheet', 'agents', 'v=B&group=space&sort=attention&sheet=group&ind=ring&density=roomy'],
	['04-agents-B-folder-name', 'agents', 'v=B&group=folder&sort=name&ind=ring&density=tight'],
	['04-agents-C', 'agents', 'v=C&ind=ring&density=roomy'],
	['04-agents-C-space', 'agents', 'v=C&sub=space&ind=ring&density=roomy'],
	['05-workspace', 'workspace', 'ind=ring'],
	['05-workspace-one-machine', 'workspace', 'machines=1&ind=ring'],
	['05-workspace-dag', 'workspace', 'ind=ring&theme=dag'],
	['06-topbar-one', 'topbar', 'v=one', { full: true }],
	['06-topbar-two', 'topbar', 'v=two', { full: true }],
	['06-topbar-edge', 'topbar', 'v=edge', { full: true }],
	['06-topbar-one-dag', 'topbar', 'v=one&theme=dag', { full: true }],
	['07-native', 'native', ''],
	['07-native-top', 'native', '', { act: SCROLL_TOP }],
	['07-native-typing', 'native', '', { act: 'document.querySelector("#session textarea").focus()', type: 'Og gjør det samme i lyst tema,\nover to linjer.' }],
	['07-native-call', 'native', 'call=live', { act: SCROLL_TOP }],
	['07-native-dag', 'native', 'theme=dag', { act: SCROLL_TOP }],
	['08-terminal', 'terminal', '', { full: true }],
	['08-terminal-dag', 'terminal', 'theme=dag', { full: true }],
	// As the phone app's hybrid preview loads them (`?embed=1`: no gallery chrome; the app draws the frame).
	['09-app-native', 'native', 'embed=1&rounds=12'],
	['09-app-agents', 'agents', 'embed=1&v=A&preset=needs&open=all'],
].filter(([name]) => name.startsWith(only));

await mkdir(shots, { recursive: true });
const profile = await mkdtemp(join(tmpdir(), 'gjetr-ui-'));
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
const metrics = (height) => page('Emulation.setDeviceMetricsOverride', { width: W, height, deviceScaleFactor: 2, mobile: true });
await page('Page.enable');
await page('Runtime.enable');
await metrics(H);
await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

const evaluate = async (expression) => {
	const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
	if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
	return r.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
try {
	for (const [name, file, query, opts = {}] of LIST) {
		if (!existsSync(join(here, `dist/${file}.html`))) {
			console.log(`skip  ${name} (no dist/${file}.html)`);
			continue;
		}
		events = [];
		await metrics(H);
		await page('Page.navigate', { url: `file://${join(here, `dist/${file}.html`)}${query ? `?${query}` : ''}` });
		let state = '';
		for (let i = 0; i < 100 && !state; i++) {
			await sleep(100);
			state = await evaluate('document.documentElement.dataset.ready ?? document.documentElement.dataset.error ?? ""').catch(() => '');
		}
		if (state !== '1') throw new Error(`${name}: page not ready (${state || 'timeout'})`);
		await sleep(250);
		if (opts.act) await evaluate(opts.act);
		if (opts.type) await page('Input.insertText', { text: opts.type });
		if (opts.act || opts.type) await sleep(300);
		if (opts.full) {
			const height = await evaluate('Math.ceil(document.documentElement.scrollHeight)');
			await metrics(Math.max(H, height));
			await sleep(150);
		}
		const { data } = await page('Page.captureScreenshot', { format: 'png' });
		await writeFile(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
		const errors = events
			.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
			.map((e) => (e.method === 'Runtime.exceptionThrown' ? e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text : e.params.args.map((a) => a.value ?? a.description).join(' ')));
		failed += errors.length;
		console.log(`${errors.length ? 'ERROR' : 'wrote'} shots/${name}.png${errors.length ? `\n  ${errors.join('\n  ')}` : ''}`);
	}
} finally {
	ws.close();
	chromium.kill();
	await sleep(200);
	await rm(profile, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
