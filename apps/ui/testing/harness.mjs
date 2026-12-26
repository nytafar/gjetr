// The built pages in headless Chromium, over the DevTools protocol and without a test library: what every page
// script here needs behind one interface. A script keeps its cases; the browser, the server for dist/, the fake
// app, the waiting, the pictures and the console errors are here.
//   runCases(cases, run)   named cases one after another on one page; a case fails on what it throws and on any
//                          console error. Reads the script's `[name-prefix] [--no-shots]`.
//   openPage()             the page by itself (`t`), for a page that is not in dist/.
// CHROMIUM=/path picks the browser.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';

const ui = resolve(import.meta.dirname, '..');
export const DIST = join(ui, 'dist');
const SHOTS = join(ui, 'shots');
/** How long a wait may take, times this: a CI machine is slower, and a wait that succeeds costs nothing more. */
const PATIENCE = process.env.CI ? 4 : 1;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.map': 'application/json', '.json': 'application/json', '.woff2': 'font/woff2', '.ttf': 'font/ttf' };

/** dist/ over http on a free port, as the app serves it: one origin, so a page can read the pages in its frames. */
async function serve(dist) {
	const server = createServer(async (req, res) => {
		try {
			const body = await readFile(join(dist, new URL(req.url, 'http://x').pathname));
			res.writeHead(200, { 'content-type': TYPES[extname(new URL(req.url, 'http://x').pathname)] ?? 'application/octet-stream' }).end(body);
		} catch {
			res.writeHead(404).end();
		}
	}).listen(0, '127.0.0.1');
	await new Promise((r) => server.once('listening', r));
	return { base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** Chromium with one tab: `command` sends to the tab, `on` hears its events. */
async function chromium() {
	const profile = await mkdtemp(join(tmpdir(), 'gjetr-ui-'));
	const child = spawn(process.env.CHROMIUM ?? 'chromium', [
		'--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
	], { env: { ...process.env, TMPDIR: profile } });
	const gone = new Promise((r) => child.once('close', r));
	// A script that stops in the middle does not leave it running.
	const orphan = () => {
		child.kill('SIGKILL');
		rmSync(profile, { recursive: true, force: true });
	};
	process.once('exit', orphan);
	const wsUrl = await new Promise((resolve, reject) => {
		let err = '';
		child.stderr.on('data', (d) => {
			err += d;
			const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
			if (m) resolve(m[1]);
		});
		child.on('error', reject);
		child.on('exit', () => reject(new Error(`chromium exited: ${err}`)));
		setTimeout(() => reject(new Error('no DevTools endpoint after 15 s')), 15000 * PATIENCE).unref();
	});
	const ws = new WebSocket(wsUrl);
	await new Promise((r) => ws.addEventListener('open', r, { once: true }));
	let nextId = 0;
	const waiting = new Map();
	const handlers = new Map();
	ws.addEventListener('message', (m) => {
		const msg = JSON.parse(m.data);
		const asked = waiting.get(msg.id);
		if (asked) {
			waiting.delete(msg.id);
			if (msg.error) asked.reject(new Error(msg.error.message));
			else asked.resolve(msg.result);
		} else handlers.get(msg.method)?.(msg.params);
	});
	const send = (method, params = {}, sessionId) =>
		new Promise((resolve, reject) => {
			const id = ++nextId;
			waiting.set(id, { resolve, reject });
			ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
		});
	const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
	const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
	return {
		command: (method, params) => send(method, params, sessionId),
		on: (method, handler) => handlers.set(method, handler),
		async close() {
			ws.close();
			child.kill();
			await gone;
			process.off('exit', orphan);
			await rm(profile, { recursive: true, force: true }).catch(() => {});
		},
	};
}

/** In the page: its document and those in its frames. */
const DOCS = "[document, ...[...document.querySelectorAll('iframe')].map((f) => f.contentDocument)]";
/** Drawn, or failed and saying why. */
const READY = `${DOCS}.every((d) => d?.readyState === 'complete' && (d.documentElement.dataset.ready === '1' || !!d.documentElement.dataset.error))`;
/** The fonts load from the bundle; font-display: block draws no text until they have. */
const FONTS = `Promise.all(${DOCS}.map((d) => d.fonts.ready)).then(() => true)`;
/**
 * Holds what moves without end (a working row's ring, the caret), drawn so, so that two pictures of one page are
 * equal; or lets it go.
 */
const HOLD = (on) => `(async () => {
	for (const d of ${DOCS}) {
		if (d.activeElement) d.activeElement.style.caretColor = ${on} ? 'transparent' : '';
		for (const a of d.getAnimations()) {
			if (a.effect.getComputedTiming().iterations !== Infinity) continue;
			if (${on}) { a.pause(); a.currentTime = 0; } else a.play();
		}
	}
	for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r));
})()`;

/**
 * One page at a phone's size (or `width` × `height`, in CSS pixels; `scale`: pixels per one, `mobile`: as a
 * phone's browser lays out). `shots`: the folder pictures go to, null to take none.
 */
export async function openPage({ width = 412, height = 915, scale = 2, mobile = true, dist = DIST, shots = SHOTS } = {}) {
	const pages = await serve(dist);
	const tab = await chromium().catch((e) => {
		pages.close();
		throw e;
	});
	const { command, on } = tab;
	let errors = [];
	/** What undoes each thing a case put in the page's way. */
	let undo = [];
	let view = { width, height };
	const metrics = (w, h) => command('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: scale, mobile });
	await command('Page.enable');
	await command('Runtime.enable');
	on('Runtime.exceptionThrown', ({ exceptionDetails: e }) => errors.push(e.exception?.description ?? e.text));
	on('Runtime.consoleAPICalled', ({ type, args }) => type === 'error' && errors.push(args.map((a) => a.value ?? a.description).join(' ')));
	await metrics(width, height);
	await command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });

	const t = {
		/** A DevTools command to the tab, for what has no name here. */
		command,
		/** The value of an expression in the page (awaited); throws what it throws. */
		async eval(expression) {
			const r = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
			if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
			return r.result.value;
		},
		/** Waits until the expression is true in the page. */
		async until(what, expression, ms = 4000) {
			for (let waited = 0; ; waited += 100) {
				if (await t.eval(`!!(${expression})`).catch(() => false)) return;
				if (waited >= ms * PATIENCE) throw new Error(`${what}: not after ${ms * PATIENCE} ms`);
				await sleep(100);
			}
		},

		/** Opens dist/<page>.html and waits until it is drawn. */
		async open(page, query = '') {
			if (!existsSync(join(dist, `${page}.html`))) throw new Error(`no ${join(dist, page)}.html: run \`node build.mjs\` first`);
			await command('Page.navigate', { url: `${pages.base}/${page}.html${query ? `?${query}` : ''}` });
			await t.ready();
		},
		/** Waits until the page and those in its frames are drawn. */
		async ready() {
			await t.until('the page', READY, 15000);
			const error = await t.eval('document.documentElement.dataset.error ?? null');
			if (error) throw new Error(error);
		},
		/** A script that runs in each page opened from now on, before the page's own. */
		async inject(source) {
			const { identifier } = await command('Page.addScriptToEvaluateOnNewDocument', { source });
			undo.push(() => command('Page.removeScriptToEvaluateOnNewDocument', { identifier }));
		},
		/** The app's end of the bridge, faked in the page by testing/<name>.js with the case's fixture. */
		fake: (name, fixture) => t.inject(readFileSync(join(import.meta.dirname, `${name}.js`), 'utf8').replace('})(__FIXTURE__);', () => `})(${JSON.stringify(fixture)});`)),
		/**
		 * The app's end of the bridge outside the page: `end(post)` is given what posts to the page, and hears each
		 * message the page posts in `receive(m)`; `close()` when the case is over. The page's messages are in `__posted` too.
		 */
		async app(end) {
			const post = (m) => void command('Runtime.evaluate', { expression: `window.gjetrBridge?.onmessage?.({ data: ${JSON.stringify(JSON.stringify(m))} })` }).catch(() => {});
			const { receive, close } = end(post);
			on('Runtime.bindingCalled', ({ payload }) => void receive(JSON.parse(payload)));
			await command('Runtime.addBinding', { name: '__toApp' });
			await t.inject('window.__posted = []; window.gjetrBridge = { onmessage: null, postMessage(m) { window.__posted.push(JSON.parse(m)); window.__toApp(m); } };');
			undo.push(() => command('Runtime.removeBinding', { name: '__toApp' }), close);
		},
		/** Answers the page's requests to a url pattern: `answer(url)` gives the type and the bytes, or null for a 404. */
		async route(urlPattern, answer) {
			on('Fetch.requestPaused', ({ requestId, request }) => {
				const got = answer(new URL(request.url));
				void command('Fetch.fulfillRequest', {
					requestId,
					responseCode: got ? 200 : 404,
					responseHeaders: [{ name: 'Content-Type', value: got?.type ?? 'text/plain' }, { name: 'Cache-Control', value: 'max-age=86400' }],
					body: got?.body.toString('base64') ?? '',
				});
			});
			await command('Fetch.enable', { patterns: [{ urlPattern }] });
			undo.push(() => command('Fetch.disable'));
		},

		async click(selector) {
			await t.until(`${selector} to click`, `document.querySelector(${JSON.stringify(selector)})`);
			await t.eval(`document.querySelector(${JSON.stringify(selector)}).click()`);
		},
		async longPress(selector) {
			await t.until(`${selector} to press`, `document.querySelector(${JSON.stringify(selector)})`);
			const point = await t.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
			await command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
			await sleep(700);
			await command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		},
		/** Types into the field, as a keyboard does. */
		async type(selector, text) {
			await t.eval(`document.querySelector(${JSON.stringify(selector)}).focus()`);
			await command('Input.insertText', { text });
		},
		/** Waits until the page has posted the app a message `test` takes (the fake app keeps them in `__posted`). */
		async posted(what, test, ms = 4000) {
			for (let waited = 0; ; waited += 100) {
				const all = await t.eval('window.__posted');
				if (all.some(test)) return;
				if (waited >= ms * PATIENCE) throw new Error(`${what}: not posted (${JSON.stringify(all.map((m) => m.t))})`);
				await sleep(100);
			}
		},

		/** The window's size from now on, in CSS pixels. */
		async size(w, h) {
			view = { width: w, height: h };
			await metrics(w, h);
		},
		/** A picture, <name>.png in the pictures' folder. `full`: the whole page, not one window of it. `clip`: that part. */
		async shot(name, { full = false, clip } = {}) {
			await sleep(200);
			if (full) {
				await metrics(view.width, Math.max(view.height, await t.eval('Math.ceil(document.documentElement.scrollHeight)')));
				await sleep(150);
			}
			await t.eval(FONTS);
			if (shots) {
				await t.eval(HOLD(true));
				const { data } = await command('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
				const file = join(shots, `${name}.png`);
				await mkdir(dirname(file), { recursive: true });
				await writeFile(file, Buffer.from(data, 'base64'));
				await t.eval(HOLD(false));
			}
			if (full) await metrics(view.width, view.height);
		},

		/** Console errors and exceptions since the last call. */
		errors() {
			const all = errors;
			errors = [];
			return all;
		},
		/** The tab as a new case finds it: no page, nothing kept from the last one, nothing injected or answered for it. */
		async reset() {
			for (const f of undo.splice(0)) await f();
			await command('Page.navigate', { url: 'about:blank' });
			await command('Storage.clearDataForOrigin', { origin: pages.base, storageTypes: 'all' });
			await t.size(width, height);
		},
		async close() {
			pages.close();
			await tab.close();
		},
	};
	return t;
}

/**
 * Runs `run(t, case)` for each case whose name starts with the script's first word, and prints how each went.
 * `options`: openPage's, and `only` in place of that word. The script's exit code says whether any failed.
 */
export async function runCases(cases, run, options = {}) {
	const args = process.argv.slice(2);
	const { only = args.find((a) => !a.startsWith('--')) ?? '', shots = SHOTS, ...page } = options;
	const t = await openPage({ ...page, shots: args.includes('--no-shots') ? null : shots });
	try {
		for (const c of cases.filter((x) => x.name.startsWith(only))) {
			const problems = [];
			await run(t, c).catch((e) => problems.push(e instanceof Error ? e.message : String(e)));
			problems.push(...t.errors());
			await t.reset();
			console.log(`${problems.length ? 'FAIL' : 'ok  '} ${c.name}${problems.map((p) => `\n  ${p}`).join('')}`);
			if (problems.length) process.exitCode = 1;
		}
	} finally {
		await t.close();
	}
}
