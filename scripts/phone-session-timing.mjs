// How long a session takes to draw on the phone: from the session page's start to its first turn on
// screen, on the page's own clock. It only watches: it opens nothing and types nothing. Open sessions
// in the app (by hand or with `adb shell input tap`) while it runs; each new session page gives a row.
//
//   node scripts/phone-session-timing.mjs [--serial S] [--port 9333] [--for 120] [--settle 4000]
//
// Needs adb on PATH (or ANDROID_HOME) and the app's WebView debugging, which the app turns on.
// Columns: addr; ms from the page's start (performance.timeOrigin) to the first turn in the DOM;
// turns then; ms to the last change in the number of turns within --settle; turns then; when the
// page started (wall clock on the phone). "attached late" means the page was already drawing when
// the watcher got to it, so the first-turn time is an upper bound read from when it looked.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { serial: { type: 'string' }, port: { type: 'string', default: '9333' }, for: { type: 'string', default: '120' }, settle: { type: 'string', default: '4000' } } });
const sdk = process.env.ANDROID_HOME ?? join(process.env.HOME ?? '', 'Android/Sdk');
const adbBin = existsSync(join(sdk, 'platform-tools/adb')) ? join(sdk, 'platform-tools/adb') : 'adb';
const adb = (...args) => execFileSync(adbBin, [...(values.serial ? ['-s', values.serial] : []), ...args], { encoding: 'utf8' }).trim();
const PKG = 'no.kaupang.gjetr'; // the applicationId (the Kotlin packages keep no.nyta.gjetrlive)
const port = Number(values.port);

const pid = adb('shell', 'pidof', PKG);
if (!pid) throw new Error(`${PKG} is not running`);
adb('forward', `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);

const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((p) => p.type === 'page' && /\/native\.html/.test(p.url));

/** Runs in the page: resolves once the turns have stopped changing for `settle` ms after the first. */
const WATCH = (settle) => `new Promise((resolve) => {
	const count = () => document.querySelectorAll('.herdr-native-turn').length;
	const started = performance.now();
	let first = null, firstTurns = 0, last = null, lastTurns = 0;
	const late = count() > 0;
	const look = () => {
		const n = count();
		if (n && first === null) { first = performance.now(); firstTurns = n; last = first; lastTurns = n; }
		else if (n !== lastTurns && first !== null) { last = performance.now(); lastTurns = n; }
		if (first !== null && performance.now() - last > ${settle}) return done();
		if (performance.now() - started > 30000) return done();
		requestAnimationFrame(look);
	};
	const done = () => resolve(JSON.stringify({ late, first, firstTurns, last, lastTurns, origin: performance.timeOrigin, hidden: document.hidden }));
	look();
})`;

async function watch(page) {
	const addr = new URL(page.url).searchParams.get('addr') ?? new URL(page.url).searchParams.get('line') ?? '?';
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error('no DevTools socket')); });
	const answer = new Promise((resolve) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) resolve(m.result?.result?.value ?? null); }; ws.onclose = () => resolve(null); });
	ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: WATCH(Number(values.settle)), awaitPromise: true, returnByValue: true } }));
	const raw = await answer;
	ws.close();
	if (!raw) return console.log([addr, 'page closed before it settled'].join('\t'));
	const r = JSON.parse(raw);
	const ms = (v) => (v === null ? '-' : Math.round(v));
	console.log([addr, ms(r.first), r.firstTurns, ms(r.last), r.lastTurns, new Date(r.origin).toISOString().slice(11, 23), r.late ? 'attached late' : ''].join('\t'));
}

console.log(['addr', 'first turn ms', 'turns', 'settled ms', 'turns', 'page start', ''].join('\t'));
const seen = new Set((await pages()).map((p) => p.id));
const end = Date.now() + Number(values.for) * 1000;
const running = [];
while (Date.now() < end) {
	for (const p of await pages().catch(() => [])) {
		if (seen.has(p.id)) continue;
		seen.add(p.id);
		running.push(watch(p).catch((e) => console.log(`? ${e.message}`)));
	}
	await new Promise((r) => setTimeout(r, 40));
}
await Promise.all(running);
process.exit(0);
