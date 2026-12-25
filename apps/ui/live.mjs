// The native view in live mode (design 07, F2) against the phone app's end of the bridge, faked in the page
// (testing/fake-bridge.js) and fed protocol 3's session subscription: the turns of fixtures/protocol3's session
// snapshot, with the agent, the info and the waiting request of a fixtures/session case where one matters
// (those keep v1's shapes in protocol 3). The real web bundle, the plugin's real surface, in headless Chromium
// at a phone's size. Checks what the reader sees and what the
// page sends the app, takes a screenshot of each case into shots/, and fails on a console error or an icon
// the bundle lacks.
//   node live.mjs [case-prefix]      (after `node build.mjs`; CHROMIUM=/path to pick the browser)
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const sessions = join(here, '../../fixtures/session');
const p3 = join(here, '../../fixtures/protocol3/valid');
const shots = join(here, 'shots');
const only = process.argv[2] ?? '';
const fake = readFileSync(join(here, 'testing/fake-bridge.js'), 'utf8');

const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
/** fixtures/protocol3's session snapshot: its header's epoch and rev, its body. */
function p3snap() {
	const { header, body } = json(join(p3, 'host.sub.snap.session.json'));
	return { epoch: header.epoch, rev: header.rev, snap: { ...body, pending: null } };
}
/** A fixtures/session case's snapshot (v1): its agent, info, waiting request and rows. */
const v1open = (name) => json(join(sessions, name, 'open.json'));
/** The protocol 3 snapshot with a case's agent, info, request and rows. */
function withCase(name, over = {}) {
	const base = p3snap();
	const { agent, addr, info, pending, rows } = v1open(name);
	return { ...base, snap: { ...base.snap, agent, addr, info, pending, rows, ...over } };
}
const text = (key, body, cuts) => ({ key, kind: 'text', messageId: key, text: body, ...(cuts ? { cuts } : {}) });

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

/** The protocol 3 request a posted message carries, if it is one. */
const req = (m) => (m.t === 'req' ? m.body : null);

/** What the shell serves at `/gjetr-image/<sessionKey>/<record>/<index>` in the images case: the README's phone pictures. */
const IMAGE_FILES = { 'u-1': 'native-view.webp', 'r-a': 'agents.webp', 'r-b': 'appearance.webp', 'r-c': 'appearance-landscape.webp' };
const imageEntry = (record, mediaType = 'image/webp') => ({ key: `i-${record}`, kind: 'image', id: `${record}#0`, record, index: 0, mediaType });

const CASES = [
	{
		name: 'claude-working',
		attention: 'working',
		make() {
			const f = p3snap();
			const live = f.snap.turns.at(-1);
			return { ...f, timed: [{ after: 2000, body: { turns: [{ id: live.id, head: { live: false, outcome: 'completed' }, set: [text('x:done', 'The tests pass now: the parser takes the empty input, and the error says which line.')] }] } }] };
		},
		async run(t) {
			await t.until('the turns are drawn', 'document.querySelectorAll(".herdr-native-turn").length >= 2');
			// The host's count of the turn's failed calls (protocol 3 `failedCalls`), as a line at the turn's end.
			await t.until('the failed-call line', '/1 tool call in this turn failed/.test(document.querySelector(".herdr-native-turn").textContent)');
			await t.until('the live turn finishes from the script', '[...document.querySelectorAll(".herdr-native-turn")].at(-1).textContent.length > 40', 8000);
			await t.shot('12-live-claude-working');
			// Working: Stop interrupts; a typed prompt waits in the host's queue (ADR-0010).
			await t.until('Stop shows while the agent works', '!document.querySelector(".herdr-native-prompt-stop")?.classList.contains("herdr-is-hidden")');
			await t.click('.herdr-native-prompt-stop');
			await t.posted('interrupt', (m) => req(m)?.t === 'session.interrupt');
			await t.type('Then run the linter too');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt, for the host to hold', (m) => req(m)?.t === 'session.prompt' && m.body.when === 'queue' && m.body.text === 'Then run the linter too');
			await t.until('the prompt is held as a queued row', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			await t.shot('12-live-claude-queued');
			if ((await t.requests()).some((m) => req(m)?.t === 'session.prompt' && m.body.when !== 'queue')) throw new Error('the page sent a queued prompt itself');
			// A second one, discarded on its row: the host's queue drops it.
			await t.type('And this one, never mind');
			await t.click('.herdr-native-prompt-send');
			await t.until('both are held', 'document.querySelectorAll(".herdr-native-queue-row").length === 2');
			await t.eval('document.querySelectorAll(".herdr-native-queue-discard")[1].click()');
			await t.posted('discard', (m) => req(m)?.t === 'session.queue' && m.body.action === 'discard');
			await t.until('one row is left', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			// The turn ends: the host sends the row, and its sent row and turn come back. The page sends nothing.
			await t.eval('window.__fake.term("done")');
			await t.until('the queue empties', 'document.querySelectorAll(".herdr-native-queue-row").length === 0', 6000);
			await t.until('the queued prompt starts a turn', '[...document.querySelectorAll(".herdr-native-turn")].some((el) => el.textContent.includes("Then run the linter too"))', 6000);
			if ((await t.requests()).some((m) => req(m)?.t === 'session.prompt' && m.body.when !== 'queue')) throw new Error('the page sent a queued prompt itself');
		},
	},
	{
		name: 'code-copy',
		attention: 'done',
		make() {
			const f = p3snap();
			const long = `const line = '${'wide '.repeat(30)}';`;
			const body = ['One line:', '```sh\nnpm test\n```', 'A wide one:', '```js\n' + long + '\n\tconst b = 2;\n```', '| a | b |\n|---|---|\n| 1 | 2 |', 'After.'].join('\n\n');
			return { ...f, snap: { ...f.snap, turns: [{ id: 'u-code', n: 1, live: false, outcome: 'completed', prompt: 'Show me code', headings: [], entries: [text('x:code', body)] }], earlier: null } };
		},
		async run(t) {
			await t.until('both code blocks have a button', 'document.querySelectorAll(".gj-code > .gj-code-copy").length === 2');
			await t.eval('window.__copied = []; Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (s) => { window.__copied.push(s); } } })');
			if (await t.eval('!!document.querySelector("table button")')) throw new Error('a table has a copy button');
			const moved = await t.eval(`(() => {
				const box = document.querySelectorAll('.gj-code')[1], pre = box.querySelector('pre'), at = () => box.querySelector('.gj-code-copy').getBoundingClientRect().left;
				const before = at();
				pre.scrollLeft = 1e6;
				return { scrolled: pre.scrollLeft, by: at() - before, right: innerWidth - box.querySelector('.gj-code-copy').getBoundingClientRect().right };
			})()`);
			if (!(moved.scrolled > 100) || moved.by !== 0 || moved.right < 0) throw new Error(`the button moved with the code: ${JSON.stringify(moved)}`);
			await t.shot('12-live-code-copy');
			await t.eval('document.querySelectorAll(".gj-code-copy")[1].click()');
			await t.until('it says so', 'document.querySelectorAll(".gj-code-copy")[1].getAttribute("aria-label") === "Copied"');
			const copied = await t.eval('window.__copied');
			if (copied.length !== 1 || !copied[0].startsWith("const line = 'wide ") || !copied[0].endsWith('\n\tconst b = 2;')) throw new Error(`copied: ${JSON.stringify(copied)}`);
			await t.until('it goes back', 'document.querySelectorAll(".gj-code-copy")[1].getAttribute("aria-label") === "Copy code"', 4000);
		},
	},
	{
		name: 'codex-approval',
		attention: 'blocked',
		make: () => withCase('codex-approval'),
		async run(t) {
			await t.until('the waiting card stands in for the box', '!!document.querySelector(".herdr-native-waiting")');
			const title = await t.eval('document.querySelector(".herdr-native-waiting-title")?.textContent');
			if (title !== 'Waiting for you') throw new Error(`card title: ${title}`);
			await t.shot('12-live-codex-approval');
			await t.click('.herdr-native-waiting-allow');
			await t.posted('the answer', (m) => req(m)?.t === 'session.answer' && m.body.answer.t === 'codex' && m.body.answer.decision === 'accept');
			await t.eval('window.__fake.term("working")');
			await t.until('the card goes once the host clears the request', '!document.querySelector(".herdr-native-waiting")', 6000);
			await t.shot('12-live-codex-answered');
		},
	},
	{
		name: 'claude-question',
		attention: 'blocked',
		make: () => withCase('claude-question'),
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
		make: () => ({ ...withCase('codex-first-message', { turns: [], earlier: 0 }), rotate: true }),
		async run(t) {
			await t.until('the empty line', '/No turns in this session yet/.test(document.body.textContent)');
			await t.type('Write a haiku about sheep');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the first prompt', (m) => req(m)?.t === 'session.prompt' && m.body.when === 'now');
			await t.until('the rotation brings the thread and its answer', 'document.querySelectorAll(".herdr-native-turn").length >= 1', 8000);
			await t.shot('12-live-codex-first-message');
		},
	},
	{
		name: 'codex-unconfirmed',
		attention: 'idle',
		make: () => withCase('codex-unconfirmed'),
		async run(t) {
			await t.until('the turn', 'document.querySelectorAll(".herdr-native-turn").length >= 1');
			await t.shot('12-live-codex-unconfirmed');
		},
	},
	{
		name: 'long-500',
		attention: 'idle',
		make() {
			const f = p3snap();
			const [done] = f.snap.turns;
			const turns = Array.from({ length: 20 }, (_, i) => ({ ...done, id: `u-long-${481 + i}`, n: 481 + i }));
			return { ...f, snap: { ...f.snap, turns, earlier: 480 } };
		},
		async run(t) {
			await t.until('the newest twenty', 'document.querySelectorAll(".herdr-native-turn").length === 20');
			await t.eval('document.querySelector(".herdr-native-turns").scrollTop = 0');
			await t.until('the earlier-turns bar', '/480/.test(document.querySelector(".herdr-native-earlier")?.textContent ?? "")');
			await sleep(200); // the scroll is seen a frame later: until then the view follows the end
			const top = (i) => t.eval(`Math.round(document.querySelectorAll('.herdr-native-turn')[${i}].getBoundingClientRect().top)`);
			const before = await top(0);
			await t.click('.herdr-native-earlier-load');
			await t.posted('earlier', (m) => req(m)?.t === 'session.earlier');
			await t.until('a page in front', 'document.querySelectorAll(".herdr-native-turn").length === 40');
			await sleep(500);
			const after = await top(20);
			if (Math.abs(after - before) > 2) throw new Error(`the reader was moved: ${before} -> ${after}`);
			await t.shot('12-live-long-earlier');
		},
	},
	{
		// A long session opens on its tail and is said again once it is read whole: the turns before the tail come
		// in a second snapshot, with an epoch of its own when what was shown first came from the phone's store.
		name: 'tail-then-whole',
		attention: 'idle',
		make() {
			const f = p3snap();
			const turn = (id, n) => ({ id, n, live: false, prompt: `Ask ${id}`, headings: [], entries: [text(`x:${id}`, `Answer ${id}. ${'More of it. '.repeat(120)}`)] });
			const whole = ['one', 'two', 'three', 'four', 'last'].map((id, i) => turn(id, i + 1));
			return { ...f, whole, snap: { ...f.snap, turns: [turn('cut', 1), { ...whole.at(-1), n: 2 }], earlier: 'unknown' } };
		},
		async run(t) {
			const order = '[...document.querySelectorAll(".herdr-native-turn")].map((e) => /Ask (cut|one|two|three|four|last)/.exec(e.textContent)?.[1]).join()';
			await t.until('the tail', `${order} === 'cut,last'`);
			await sleep(300);
			await t.eval('window.__fake.whole()');
			await t.until('the whole session', 'document.querySelectorAll(".herdr-native-turn").length === 5');
			const drawn = await t.eval(order);
			if (drawn !== 'one,two,three,four,last') throw new Error(`drawn in the order ${drawn}`);
			await sleep(300);
			const gap = await t.eval('(() => { const e = document.querySelector(".herdr-native-turns"); return e.scrollHeight - e.clientHeight - e.scrollTop; })()');
			if (gap > 24) throw new Error(`the view left the end: ${gap} px short of it`);
		},
	},
	{
		name: 'tail-then-whole-reading',
		attention: 'idle',
		make() {
			return CASES.find((c) => c.name === 'tail-then-whole').make();
		},
		async run(t) {
			const top = '(() => { const e = [...document.querySelectorAll(".herdr-native-turn")].find((x) => /Ask last/.test(x.textContent)); return Math.round(e.getBoundingClientRect().top); })()';
			await t.until('the tail', 'document.querySelectorAll(".herdr-native-turn").length === 2');
			await sleep(300);
			await t.eval('(() => { const e = document.querySelector(".herdr-native-turns"); e.scrollTop -= 200; })()');
			await sleep(300);
			const before = await t.eval(top);
			await t.eval('window.__fake.whole()');
			await t.until('the whole session', 'document.querySelectorAll(".herdr-native-turn").length === 5');
			await sleep(500);
			const after = await t.eval(top);
			if (Math.abs(after - before) > 2) throw new Error(`the reader was moved: ${before} -> ${after}`);
		},
	},
	{
		name: 'oversized',
		attention: 'idle',
		make() {
			const f = p3snap();
			const long = { id: 'u-big', n: 3, live: false, prompt: 'A long one'.repeat(20), headings: [], cuts: [{ path: ['prompt'], omitted: 12000 }, { path: ['entries'], omitted: 140 }], entries: [text('x:big', 'Lorem ipsum '.repeat(300), [{ path: ['text'], omitted: 28000 }])] };
			return { ...f, snap: { ...f.snap, turns: [...f.snap.turns.map((x) => ({ ...x, live: false })), long] } };
		},
		async run(t) {
			await t.until('the turns', 'document.querySelectorAll(".herdr-native-turn").length >= 1');
			await t.until('the cut note', '/more characters are not shown on the phone/.test(document.body.textContent)');
		},
	},
	{
		name: 'hostile-markdown',
		attention: 'idle',
		make() {
			const f = p3snap();
			const last = f.snap.turns.at(-1);
			f.snap.turns = [...f.snap.turns.slice(0, -1), { ...last, live: false, entries: [...last.entries, text('x:hostile', HOSTILE)] }];
			return f;
		},
		async run(t) {
			await t.until('the hostile text is drawn', '/Hostile Markdown/.test(document.body.textContent)');
			await sleep(300);
			const found = await t.eval(`(() => {
				const root = document.getElementById('session');
				return {
					pwned: window.__pwned ?? null,
					script: root.querySelectorAll('script, iframe, form, img').length,
					// Inside the turns only: the plugin sets layout variables on its own elements, and on its read-aloud
					// control, which sits inside a turn.
					styled: root.querySelectorAll('.herdr-native-turn [style]:not(.herdr-read-aloud)').length,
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
	{
		// The app names the theme in the session view's address (it gets no prefs): the page has to follow it.
		name: 'theme-in-address',
		attention: 'idle',
		query: 'theme=melange&mode=light&oled=0&dens=compact&shape=square&read=l',
		make() {
			const f = p3snap();
			return { ...f, snap: { ...f.snap, turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
		},
		async run(t) {
			await t.until('the turns', 'document.querySelectorAll(".herdr-native-turn").length >= 1');
			const got = await t.eval('(() => { const d = document.documentElement, s = getComputedStyle(d); return [d.dataset.theme, d.dataset.mode, d.dataset.dens, d.dataset.shape, d.dataset.read, s.getPropertyValue("--gj-surface").trim(), s.getPropertyValue("--gj-radius").trim(), document.body.classList.contains("theme-light")].join(" "); })()');
			if (got !== 'melange light compact square l #f1f1f1 2px true') throw new Error(`the page did not follow its address: ${got}`);
		},
	},
	{
		// The fonts reach the session view only through its address (HybridPages.themeQuery), set before the first
		// paint, and the files load from the bundle (a wrong url() would fall back to the system's without a word).
		// The reading font is the answer's prose only: its table, its code and the prompt box keep theirs.
		name: 'fonts-in-address',
		attention: 'idle',
		query: 'theme=natt&fontUi=space&fontRead=newsreader&fontMono=iosevka',
		make() {
			const f = p3snap();
			const last = f.snap.turns.at(-1);
			const body = ['## The fonts', 'A paragraph with `inline code` in it.', '- a list item', '> a quote', '| a | b |\n|---|---|\n| 1 | 2 |', '```\nnpm run check\n```'].join('\n\n');
			f.snap.turns = [...f.snap.turns.slice(0, -1), { ...last, live: false, entries: [...last.entries, text('x:fonts', body)] }];
			return f;
		},
		async run(t) {
			await t.until('the answer', '[...document.querySelectorAll(".herdr-native-block")].some((b) => b.querySelector("table"))');
			await t.until('the fonts', 'document.fonts.status === "loaded"');
			const got = JSON.parse(
				await t.eval(`(() => {
				const d = document.documentElement;
				const block = [...document.querySelectorAll('.herdr-native-block')].find((b) => b.querySelector('table'));
				const fam = (el) => (el ? getComputedStyle(el).fontFamily.split(',')[0].replace(/["']/g, '').trim() : null);
				const px = (el) => parseFloat(getComputedStyle(el).fontSize);
				const view = document.querySelector('.herdr-native-view');
				const loaded = (family) => [...document.fonts].some((f) => f.family.replace(/["']/g, '') === family && f.status === 'loaded');
				return JSON.stringify({
					attrs: [d.dataset.fontUi, d.dataset.fontRead, d.dataset.fontMono],
					prose: [fam(block.querySelector('p')), fam(block.querySelector('li')), fam(block.querySelector('h2')), fam(block.querySelector('blockquote p'))],
					table: fam(block.querySelector('td')),
					code: [fam(block.querySelector('p code')), fam(block.querySelector('pre code'))],
					prompt: fam(document.querySelector('.herdr-native-prompt-input')),
					meta: fam(document.querySelector('.herdr-native-turn-meta')),
					user: fam(document.querySelector('.herdr-native-prompt')),
					scale: +(px(block.querySelector('p')) / px(view)).toFixed(3),
					tableScale: +(px(block.querySelector('table')) / px(view)).toFixed(3),
					loaded: ['Space Grotesk', 'Newsreader', 'Iosevka'].filter(loaded),
				});
			})()`),
			);
			const want = {
				attrs: ['space', 'newsreader', 'iosevka'],
				prose: ['Newsreader', 'Newsreader', 'Newsreader', 'Newsreader'],
				table: 'Space Grotesk',
				code: ['Iosevka', 'Iosevka'],
				prompt: 'Space Grotesk',
				meta: 'Space Grotesk',
				user: 'Space Grotesk',
				scale: 1.2,
				tableScale: 0.875,
				loaded: ['Space Grotesk', 'Newsreader', 'Iosevka'],
			};
			if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`the fonts did not follow the address:\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
			await t.eval('[...document.querySelectorAll(".herdr-native-block")].find((b) => b.querySelector("table")).scrollIntoView({ block: "center" })');
			await t.shot('12-live-fonts-in-address');
		},
	},
	{
		// The images Claude looked at (ADR-0018): a row of thumbnails from the URLs the shell serves, and the viewer.
		name: 'claude-images',
		attention: 'done',
		images: true,
		make() {
			const f = p3snap();
			const first = f.snap.turns[0];
			const shot = (key, id) => ({ key, kind: 'tool', id, name: 'mcp__playwright__browser_take_screenshot', input: {}, result: 'Took a screenshot', status: 'done', notification: null, report: null });
			const turn = {
				...first,
				id: 'u-3',
				n: first.n + 2,
				prompt: 'Take screenshots of the agents list and the appearance settings',
				entries: [shot('c-a', 'toolu_a'), shot('c-b', 'toolu_b'), shot('c-c', 'toolu_c'), imageEntry('r-a'), imageEntry('r-b'), imageEntry('r-c'), text('x-3', 'Both pages draw as designed.'), imageEntry('r-gone')],
			};
			return { ...f, snap: { ...f.snap, turns: [...f.snap.turns, turn] } };
		},
		async run(t) {
			await t.until('the row of three', '[...document.querySelectorAll(".herdr-native-images")].some((row) => row.querySelectorAll(".herdr-native-image-thumb").length === 3)', 6000);
			const srcs = await t.eval('[...document.querySelectorAll(".herdr-native-image-thumb")].map((img) => img.getAttribute("src"))');
			const want = `/gjetr-image/${encodeURIComponent(p3snap().snap.sessionKey)}/r-a/0`;
			if (!srcs.includes(want)) throw new Error(`thumbnail URLs: ${JSON.stringify(srcs)}`);
			await t.until('the missing image is its label again', '[...document.querySelectorAll(".herdr-native-image")].some((b) => b.textContent === "Image (WEBP)")', 6000);
			await t.eval('[...document.querySelectorAll(".herdr-native-images")].at(-2).scrollIntoView({ block: "center" })');
			await t.shot('14-live-images-row');
			// The second of the row: the viewer opens on it, the shell is told, and a swipe's worth goes to the third.
			await t.eval('[...document.querySelectorAll(".herdr-native-images")].at(-2).querySelectorAll(".herdr-native-image")[1].click()');
			await t.until('the viewer', '!!document.querySelector(".pswp--open")');
			await t.posted('the overlay, for Back', (m) => m.t === 'overlay' && m.open === true);
			const counter = await t.eval('document.querySelector(".pswp__counter")?.textContent');
			// The session's images: the prompt's in the first turn, then the row; the one gone is not served but counted.
			if (counter !== '3 of 5') throw new Error(`counter: ${counter}`);
			await sleep(600);
			await t.shot('14-live-images-viewer');
			await t.eval('document.querySelector(".pswp__button--arrow--next").click()');
			await t.until('the next image', 'document.querySelector(".pswp__counter")?.textContent === "4 of 5"');
			await sleep(600);
			await t.shot('14-live-images-next');
			// Back from the app closes it.
			await t.eval('window.__fake.send({ v: 1, t: "back" })');
			await t.until('the viewer closes', '!document.querySelector(".pswp")', 4000);
			await t.posted('the overlay closed', (m) => m.t === 'overlay' && m.open === false);
		},
	},
];

/** Serves `/gjetr-image/…` as the shell does: the case's files, 404 for the rest. */
async function serveImages(browser, on) {
	if (!on) {
		browser.on('Fetch.requestPaused', null);
		await browser.page('Fetch.disable');
		return;
	}
	browser.on('Fetch.requestPaused', ({ requestId, request }) => {
		const record = decodeURIComponent(new URL(request.url).pathname.split('/')[3] ?? '');
		const file = IMAGE_FILES[record];
		const body = file ? readFileSync(join(here, '../../images', file)).toString('base64') : '';
		void browser.page('Fetch.fulfillRequest', {
			requestId,
			responseCode: file ? 200 : 404,
			responseHeaders: [{ name: 'Content-Type', value: file ? 'image/webp' : 'text/plain' }, { name: 'Cache-Control', value: 'max-age=86400' }],
			body,
		});
	});
	await browser.page('Fetch.enable', { patterns: [{ urlPattern: '*/gjetr-image/*' }] });
}

await mkdir(shots, { recursive: true });
if (!existsSync(join(here, 'dist/native.html'))) {
	console.error('no dist/native.html: run `node build.mjs` first');
	process.exit(1);
}
const browser = await openChromium();
let failed = 0;
try {
	for (const c of CASES.filter((x) => x.name.startsWith(only))) {
		const fixture = { ...c.make(), attention: c.attention };
		await serveImages(browser, c.images);
		const { identifier } = await browser.page('Page.addScriptToEvaluateOnNewDocument', { source: fake.replace('})(__FIXTURE__);', () => `})(${JSON.stringify(fixture)});`) });
		await browser.page('Page.navigate', { url: `file://${join(here, 'dist/native.html')}?embed=1&live=1&${c.query ?? 'theme=natt'}&addr=${fixture.snap.addr}` });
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
				// The fonts load from the bundle; font-display: block draws no text until they have.
				await browser.evaluate('document.fonts.ready.then(() => true)');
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
