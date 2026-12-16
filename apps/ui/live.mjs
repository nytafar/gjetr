// The native view in live mode (design 07, F2) against the phone app's end of the bridge, faked in the page
// (testing/fake-bridge.js) and fed the host's frames from fixtures/session: the real web bundle, the plugin's
// real surface, our adapter, in headless Chromium at a phone's size. Checks what the reader sees and what the
// page sends the app, takes a screenshot of each case into shots/, and fails on a console error or an icon
// the bundle lacks.
//   node live.mjs [case-prefix]      (after `node build.mjs`; CHROMIUM=/path to pick the browser)
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const fixtures = join(here, '../../fixtures/session');
const shots = join(here, 'shots');
const only = process.argv[2] ?? '';
const fake = readFileSync(join(here, 'testing/fake-bridge.js'), 'utf8');

function sessionCase(name) {
	const open = JSON.parse(readFileSync(join(fixtures, name, 'open.json'), 'utf8'));
	const script = readFileSync(join(fixtures, name, 'script.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
	return { open, script };
}

/** Text an agent might write to break out of the view: none of it may survive as markup. */
const HOSTILE = [
	'## Hostile Markdown',
	'<script>window.__pwned = 1</script>',
	'<img src="https://tracker.test/x.png" onerror="window.__pwned = 2" alt="tracker">',
	'[click](javascript:window.__pwned=3) and [fine](https://example.com/ok)',
	'<a href="https://example.com" onclick="window.__pwned = 4">styled</a> <span style="position:fixed;inset:0">cover</span>',
	'<iframe src="https://evil.test"></iframe><form action="https://evil.test"><input name="x"></form>',
	'- [x] done task',
	'- [ ] open task',
].join('\n\n');

const CASES = [
	{
		name: 'claude-working',
		attention: 'working',
		async run(t) {
			await t.until('the turns are drawn', 'document.querySelectorAll(".herdr-native-turn").length >= 3');
			await t.until('the live turn finishes from the script', '[...document.querySelectorAll(".herdr-native-turn")].at(-1).textContent.length > 40', 8000);
			await t.shot('12-live-claude-working');
			// Working: Stop interrupts; a typed prompt waits in the host's queue (ADR-0010).
			await t.until('Stop shows while the agent works', '!document.querySelector(".herdr-native-prompt-stop")?.classList.contains("herdr-is-hidden")');
			await t.click('.herdr-native-prompt-stop');
			await t.posted('interrupt', (m) => m.t === 'interrupt');
			await t.type('Then run the linter too');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt, for the host to hold', (m) => m.t === 'prompt' && m.when === 'queue' && m.text === 'Then run the linter too');
			await t.until('the prompt is held as a queued row', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			await t.shot('12-live-claude-queued');
			if ((await t.requests()).some((m) => m.t === 'prompt' && m.when !== 'queue')) throw new Error('the page sent a queued prompt itself');
			// A second one, discarded on its row: the host's queue drops it.
			await t.type('And this one, never mind');
			await t.click('.herdr-native-prompt-send');
			await t.until('both are held', 'document.querySelectorAll(".herdr-native-queue-row").length === 2');
			await t.eval('document.querySelectorAll(".herdr-native-queue-discard")[1].click()');
			await t.posted('discard', (m) => m.t === 'queue' && m.action === 'discard');
			await t.until('one row is left', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			// The turn ends: the host sends the row, and its sent row and turn come back. The page sends nothing.
			await t.eval('window.__fake.term("done")');
			await t.until('the queue empties', 'document.querySelectorAll(".herdr-native-queue-row").length === 0', 6000);
			await t.until('the queued prompt starts a turn', '[...document.querySelectorAll(".herdr-native-turn")].some((el) => el.textContent.includes("Then run the linter too"))', 6000);
			if ((await t.requests()).some((m) => m.t === 'prompt' && m.when !== 'queue')) throw new Error('the page sent a queued prompt itself');
		},
	},
	{
		name: 'codex-approval',
		attention: 'blocked',
		async run(t) {
			await t.until('the waiting card stands in for the box', '!!document.querySelector(".herdr-native-waiting")');
			const title = await t.eval('document.querySelector(".herdr-native-waiting-title")?.textContent');
			if (title !== 'Waiting for you') throw new Error(`card title: ${title}`);
			await t.shot('12-live-codex-approval');
			await t.click('.herdr-native-waiting-allow');
			await t.posted('the answer', (m) => m.t === 'answer' && m.answer.t === 'codex' && m.answer.decision === 'accept');
			await t.eval('window.__fake.term("working")');
			await t.until('the card goes once the host clears the request', '!document.querySelector(".herdr-native-waiting")', 6000);
			await t.shot('12-live-codex-answered');
		},
	},
	{
		name: 'claude-question',
		attention: 'blocked',
		async run(t) {
			await t.until('the question card', '!!document.querySelector(".herdr-native-waiting")');
			const text = await t.eval('document.querySelector(".herdr-native-waiting").textContent');
			if (!/asked a question/.test(text)) throw new Error(`card: ${text}`);
			await t.shot('12-live-claude-question');
			await t.click('.herdr-native-waiting-terminal');
			await t.posted('Open in terminal', (m) => m.t === 'terminal');
		},
	},
	{
		name: 'codex-first-message',
		attention: 'idle',
		timed: false,
		async run(t) {
			await t.until('the empty line', '/No turns in this session yet/.test(document.body.textContent)');
			await t.type('Write a haiku about sheep');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the first prompt', (m) => m.t === 'prompt' && m.when === 'now');
			await t.until('the rotation brings the thread and its answer', 'document.querySelectorAll(".herdr-native-turn").length >= 1', 8000);
			await t.shot('12-live-codex-first-message');
		},
	},
	{
		name: 'codex-unconfirmed',
		attention: 'idle',
		async run(t) {
			await t.until('the turn', 'document.querySelectorAll(".herdr-native-turn").length >= 1');
			await t.shot('12-live-codex-unconfirmed');
		},
	},
	{
		name: 'long-500',
		attention: 'idle',
		async run(t) {
			await t.until('the newest twenty', 'document.querySelectorAll(".herdr-native-turn").length === 20');
			await t.eval('document.querySelector(".herdr-native-turns").scrollTop = 0');
			await t.until('the earlier-turns bar', '/480/.test(document.querySelector(".herdr-native-earlier")?.textContent ?? "")');
			await t.click('.herdr-native-earlier-load');
			await t.posted('earlier', (m) => m.t === 'earlier');
			await t.until('a page in front', 'document.querySelectorAll(".herdr-native-turn").length === 40');
			await t.shot('12-live-long-earlier');
		},
	},
	{
		name: 'oversized',
		attention: 'idle',
		async run(t) {
			await t.until('the turns', 'document.querySelectorAll(".herdr-native-turn").length >= 1');
			await t.until('the cut note', '/more characters are not shown on the phone/.test(document.body.textContent)');
		},
	},
	{
		name: 'hostile-markdown',
		from: 'claude-working',
		attention: 'idle',
		timed: false,
		edit(open) {
			const last = open.turns.at(-1);
			last.live = false;
			last.items.push({ key: 'text:hostile', t: 'text', md: HOSTILE });
			return open;
		},
		async run(t) {
			await t.until('the hostile text is drawn', '/Hostile Markdown/.test(document.body.textContent)');
			await sleep(300);
			const found = await t.eval(`(() => {
				const root = document.getElementById('session');
				return {
					pwned: window.__pwned ?? null,
					script: root.querySelectorAll('script, iframe, form, img').length,
					// Inside the turns only: the plugin sets layout variables on its own elements.
					styled: root.querySelectorAll('.herdr-native-turn [style]').length,
					handlers: [...root.querySelectorAll('*')].filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).length,
					js: [...root.querySelectorAll('a')].filter((a) => /^javascript:/i.test(a.getAttribute('href') ?? '')).length,
					good: [...root.querySelectorAll('a')].some((a) => a.getAttribute('href') === 'https://example.com/ok'),
					tasks: [...root.querySelectorAll('input[type=checkbox]')].every((i) => i.disabled),
				};
			})()`);
			if (found.styled || found.pwned || found.script || found.handlers || found.js || !found.good || !found.tasks) throw new Error(`not sanitised: ${JSON.stringify(found)}`);
			await t.shot('12-live-hostile-markdown');
		},
	},
];

await mkdir(shots, { recursive: true });
if (!existsSync(join(here, 'dist/native.html'))) {
	console.error('no dist/native.html: run `node build.mjs` first');
	process.exit(1);
}
const browser = await openChromium();
let failed = 0;
try {
	for (const c of CASES.filter((x) => x.name.startsWith(only))) {
		const { open, script } = sessionCase(c.from ?? c.name);
		const fixture = { open: c.edit ? c.edit(structuredClone(open)) : open, script, attention: c.attention, timed: c.timed };
		const { identifier } = await browser.page('Page.addScriptToEvaluateOnNewDocument', { source: fake.replace('})(__FIXTURE__);', () => `})(${JSON.stringify(fixture)});`) });
		await browser.page('Page.navigate', { url: `file://${join(here, 'dist/native.html')}?embed=1&live=1&theme=natt&addr=${open.addr}` });
		const t = {
			eval: browser.evaluate,
			async until(what, expression, ms = 4000) {
				for (let waited = 0; ; waited += 100) {
					if (await browser.evaluate(`!!(${expression})`).catch(() => false)) return;
					if (waited >= ms) throw new Error(`${what}: not after ${ms} ms`);
					await sleep(100);
				}
			},
			async click(selector) {
				await t.until(`${selector} to click`, `document.querySelector(${JSON.stringify(selector)})`);
				await browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
			},
			async type(text) {
				await browser.evaluate('document.querySelector(".herdr-native-prompt-input").focus()');
				await browser.page('Input.insertText', { text });
			},
			requests: () => browser.evaluate('window.__fake.requests()'),
			async posted(what, test, ms = 4000) {
				for (let waited = 0; ; waited += 100) {
					const all = await browser.evaluate('window.__posted');
					if (all.some(test)) return;
					if (waited >= ms) throw new Error(`${what}: not posted (${JSON.stringify(all.map((m) => m.t))})`);
					await sleep(100);
				}
			},
			async shot(name) {
				await sleep(200);
				const { data } = await browser.page('Page.captureScreenshot', { format: 'png' });
				await writeFile(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
			},
		};
		let problem = null;
		try {
			await t.until('the page', 'document.documentElement.dataset.ready === "1" || document.documentElement.dataset.error');
			const error = await browser.evaluate('document.documentElement.dataset.error ?? null');
			if (error) throw new Error(error);
			await c.run(t);
			const missing = await browser.evaluate('[...document.querySelectorAll("[data-missing-icon]")].map((e) => e.dataset.missingIcon)');
			if (missing.length) throw new Error(`icons missing from the bundle: ${[...new Set(missing)].join(', ')}`);
		} catch (error) {
			problem = error instanceof Error ? error.message : String(error);
		}
		const errors = browser.errors();
		if (errors.length) problem = [problem, ...errors].filter(Boolean).join('\n  ');
		await browser.page('Page.removeScriptToEvaluateOnNewDocument', { identifier });
		if (problem) failed++;
		console.log(`${problem ? 'FAIL' : 'ok  '} ${c.name}${problem ? `\n  ${problem}` : ''}`);
	}
} finally {
	await browser.close();
}
process.exit(failed ? 1 : 0);
