// Headless Chromium over the DevTools protocol, no test library: one page at a phone's size, with its
// console errors and exceptions collected. Used by live.mjs (shot.mjs has its own copy of the same steps).
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function openChromium({ width = 412, height = 915 } = {}) {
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
	const events = [];
	/** Who handles an event as it comes (`Fetch.requestPaused`, for one), by its method. */
	const handlers = new Map();
	ws.addEventListener('message', (m) => {
		const msg = JSON.parse(m.data);
		if (msg.id && waiting.has(msg.id)) {
			const { resolve, reject } = waiting.get(msg.id);
			waiting.delete(msg.id);
			if (msg.error) reject(new Error(msg.error.message));
			else resolve(msg.result);
		} else if (msg.method && handlers.has(msg.method)) handlers.get(msg.method)(msg.params);
		else if (msg.method) events.push(msg);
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
	await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
	await page('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
	const evaluate = async (expression) => {
		const r = await page('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value;
	};
	/** Console errors and exceptions since the last call. */
	const errors = () =>
		events
			.splice(0)
			.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
			.map((e) => (e.method === 'Runtime.exceptionThrown' ? (e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text) : e.params.args.map((a) => a.value ?? a.description).join(' ')));
	const close = async () => {
		ws.close();
		chromium.kill();
		await sleep(200);
		await rm(profile, { recursive: true, force: true }).catch(() => {});
	};
	/** Handles every `method` event from now on, or none again with null. */
	const on = (method, handler) => (handler ? handlers.set(method, handler) : handlers.delete(method));
	return { page, evaluate, errors, close, on };
}
