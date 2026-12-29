// The native view in live mode (design 07, F2) against the phone app's end of the bridge, faked in the page
// (testing/fake-bridge.js) and fed protocol 3's session subscription: the turns of fixtures/protocol3's session
// snapshot, with the agent, the info and the waiting request of a fixtures/session case where one matters
// (those keep v1's shapes in protocol 3). The real web bundle, the plugin's real surface, in headless Chromium
// at a phone's size. Checks what the reader sees and what the
// page sends the app, takes a screenshot of each case into shots/, and fails on a console error or an icon
// the bundle lacks.
//   node live.mjs [case-prefix] [--no-shots]      (after `node build.mjs`; CHROMIUM=/path to pick the browser)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCases, sleep } from './testing/harness.mjs';

const here = new URL('.', import.meta.url).pathname;
const sessions = join(here, '../../fixtures/session');
const p3 = join(here, '../../fixtures/protocol3/valid');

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
/** Whether the page itself sent a prompt that was the host's to send. */
const sentItself = (t) => t.eval('window.__fake.requests().some((m) => m.t === "req" && m.body.t === "session.prompt" && m.body.when !== "queue")');
const BOX = '.herdr-native-prompt-input';

/** What the shell serves at `/gjetr-image/<sessionKey>/<record>/<index>` in the images case: the README's phone pictures. */
const IMAGE_FILES = { 'u-1': 'native-view.webp', 'r-a': 'agents.webp', 'r-b': 'appearance.webp', 'r-c': 'appearance-landscape.webp' };
const imageEntry = (record, mediaType = 'image/webp') => ({ key: `i-${record}`, kind: 'image', id: `${record}#0`, record, index: 0, mediaType });

/** Pressing as a finger or a mouse does, down and up apart, where the thing is when the press begins. */
function presser(t, kind) {
	const at = (selector, i) => t.eval(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(selector)})].at(${i}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
	const mouse = (type, p) => t.command('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, ...p });
	const touch = (type, touchPoints) => t.command('Input.dispatchTouchEvent', { type, touchPoints });
	/** `during` runs while it is down. */
	return async (selector, i = 0, during = null) => {
		const p = typeof selector === 'string' ? await at(selector, i) : selector;
		await (kind === 'mouse' ? mouse('mousePressed', p) : touch('touchStart', [p]));
		await sleep(50);
		await during?.();
		await (kind === 'mouse' ? mouse('mouseReleased', p) : touch('touchEnd', []));
	};
}

/**
 * The empty prompt box folds while nobody uses it, and only then: not for a press on a button, a menu or a queued
 * row, whatever the focus does, and nothing moves under a press.
 */
const foldCase = (kind) => ({
	name: `prompt-box-fold-${kind}`,
	attention: 'idle',
	make() {
		const f = p3snap();
		const pick = (current, ids) => ({ current: { id: current, label: current }, options: ids.map((id) => ({ id, label: id })), scopes: ['session', 'default'], enabled: true });
		const info = { ...f.snap.info, agent: 'claude-code', model: pick('Opus', ['Opus', 'Sonnet']), effort: pick('high', ['low', 'high']) };
		const rows = ['one', 'two', 'three'].map((x, i) => ({ promptId: `q${i}`, text: `queued ${x}`, state: 'queued', by: 'Pixel', at: '2026-12-12T10:08:00.000Z' }));
		return { ...f, snap: { ...f.snap, agent: 'claude-code', info, rows, turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
	},
	async run(t) {
		if (kind === 'mouse') {
			await t.command('Emulation.setTouchEmulationEnabled', { enabled: false });
			await t.command('Emulation.setDeviceMetricsOverride', { width: 900, height: 800, deviceScaleFactor: 1, mobile: false });
		}
		try {
			const press = presser(t, kind);
			const look = () => t.eval(`(() => { const box = document.querySelector('.herdr-native-prompt-card').getBoundingClientRect(); return { open: getComputedStyle(document.querySelector('.herdr-native-prompt-bar-slot')).display !== 'none', typing: document.activeElement === document.querySelector('${BOX}'), top: Math.round(box.top), queue: Math.round(document.querySelector('.herdr-native-queue').getBoundingClientRect().bottom) }; })()`);
			const is = async (what, want) => {
				const got = await look();
				if (Object.entries(want).some(([k, v]) => got[k] !== v)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
			};
			/** Longer than anything here waits for. */
			const settle = () => sleep(900);
			await t.until('the box and the queue', `!!document.querySelector('.herdr-native-session-model:not([disabled])') && document.querySelectorAll('.herdr-native-queue-row').length === 3`);
			await is('nobody has used it', { open: false });

			// A queued row's button, over the folded box: nothing moves between the press and its click.
			const { top, queue } = await look();
			await press('.herdr-native-queue-discard', 2, () => is('while a row is pressed', { open: false, top, queue }));
			await t.posted('Discard', (m) => req(m)?.t === 'session.queue' && m.body.action === 'discard' && m.body.promptId === 'q2');
			await settle();
			await is('after a row was discarded', { open: false, typing: false });
			// The + too: its menu opens, and goes again, with the box as it was.
			await press('.herdr-native-prompt-attach');
			await t.until('the + menu', '!!document.querySelector(".menu")');
			await settle();
			await is('the + menu is open', { open: false, top });
			await press({ x: 10, y: 10 });
			await t.until('the menu goes', '!document.querySelector(".menu")');

			await press(BOX);
			await t.until('the box opens', `getComputedStyle(document.querySelector('.herdr-native-prompt-bar-slot')).display !== 'none'`);
			const open = { open: true, typing: true };
			await press('.herdr-native-session-model');
			await t.until('the model card', '!!document.querySelector(".menu.is-card")');
			await settle();
			await is('the model card is open', open);
			await press('.menu-item', 4);
			await t.posted('the model', (m) => req(m)?.t === 'session.setting');
			await settle();
			await is('a model was picked', open);
			await press('.herdr-native-session-model');
			await t.until('the model card again', '!!document.querySelector(".menu.is-card")');
			await press({ x: 10, y: 10 });
			await settle();
			await is('the card was closed beside it', open);
			await press('.herdr-native-queue-discard', 1);
			await settle();
			await is('a row was discarded while typing', open);

			// The focus taken with no press behind it but the button's (iOS): still in use.
			await press('.herdr-native-session-model');
			await t.eval('document.activeElement.blur()');
			await settle();
			await is('the focus was taken by a press on a button', { open: true, typing: false });
			await press({ x: 10, y: 10 });
			await t.until('the menu goes', '!document.querySelector(".menu")');
			await settle();
			await is('the menu was closed without the focus', { open: true });

			// Elsewhere: it folds, once the press is over.
			await press('.herdr-native-turn', 0, () => is('while the conversation is pressed', { open: true }));
			await settle();
			await is('the conversation was pressed', { open: false, typing: false });

			// The setting, changed while the page is away.
			await t.eval(`localStorage.setItem('gj-fold-box', 'off'); window.dispatchEvent(new Event('focus'))`);
			await is('folding is off', { open: true, typing: false });
			await press('.herdr-native-turn');
			await settle();
			await is('folding is off, the conversation pressed', { open: true });
		} finally {
			await t.command('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
		}
	},
});

const CASES = [
	foldCase('touch'),
	foldCase('mouse'),
	{
		// `/` in the prompt box (#45): the host's list right above it, matched as it is typed, picked by a tap or by keys.
		name: 'live-commands',
		attention: 'idle',
		make() {
			const f = p3snap();
			const own = ['grilling', 'github-explore', 'codebase-design', 'domain-modeling'].map((name) => ({ insert: `/${name}`, label: name, detail: `What ${name} does, in a line that is longer than a phone is wide so that it has to be cut somewhere`, scope: 'user', kind: 'skill' }));
			const more = Array.from({ length: 120 }, (_, i) => ({ insert: `/tool-${i}`, label: `tool-${i}`, scope: 'user', kind: 'skill' }));
			return { ...f, commands: [{ insert: '/release', label: 'release', detail: 'Tag a version', scope: 'project', kind: 'command', hint: '<version>' }, ...own, ...more, { insert: '/prose:tighten', label: 'prose:tighten', scope: 'plugin', kind: 'skill' }, { insert: '/clear', label: 'clear', scope: 'builtin', kind: 'builtin', aliases: ['new'] }], snap: { ...f.snap, turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
		},
		async run(t) {
			const box = '.herdr-native-prompt-box textarea';
			const names = `[...document.querySelectorAll('.suggestion-item .herdr-prompt-suggestion-name')].map((e) => e.textContent)`;
			const value = `document.querySelector(${JSON.stringify(box)}).value`;
			const key = async (k) => {
				for (const type of ['keyDown', 'keyUp']) await t.command('Input.dispatchKeyEvent', { type, key: k, code: k, windowsVirtualKeyCode: { Enter: 13, ArrowDown: 40, Escape: 27, Tab: 9 }[k], ...(k === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
			};
			const clear = () => t.eval(`(() => { const e = document.querySelector(${JSON.stringify(box)}); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
			const over = async (where) => {
				const got = await t.eval(`(() => { const l = document.querySelector('.suggestion-container').getBoundingClientRect(), b = document.querySelector('.herdr-native-prompt-card').getBoundingClientRect(); return { gap: b.top - l.bottom, left: l.left - b.left, width: l.width - b.width, top: l.top }; })()`);
				if (got.gap < 4 || got.gap > 16 || Math.abs(got.left) > 1 || Math.abs(got.width) > 1 || got.top < 0) throw new Error(`${where}: ${JSON.stringify(got)}`);
			};
			await t.until('the prompt box', `!!document.querySelector(${JSON.stringify(box)})`);
			if ((await t.eval('window.__posted')).some((m) => req(m)?.t === 'session.complete')) throw new Error('the list was asked for before the box was used');
			await t.type(box, '/');
			await t.until('everything, by scope', `${names}.length === 127 && ${names}[0] === '/release <version>' && ${names}.at(-1) === '/clear'`);
			await over('a phone');
			await t.shot('16-live-commands');
			// A tab for each group there is; the list keeps to the one picked, and the box keeps the focus.
			const tabs = `[...document.querySelectorAll('.suggestion-tab')].map((e) => (e.ariaSelected === 'true' ? '*' : '') + e.textContent).join()`;
			const press = presser(t, 'touch');
			await t.until('the tabs', `${tabs} === '*All,Project commands,User skills,Plugin skills,Built-in'`);
			await press('.suggestion-tab', 2);
			await t.until('the user skills alone', `${tabs} === 'All,Project commands,*User skills,Plugin skills,Built-in' && ${names}.length === 124 && ${names}[0] === '/codebase-design'`);
			await over('a group');
			if (await t.eval(`document.activeElement !== document.querySelector(${JSON.stringify(box)})`)) throw new Error('a tab took the focus');
			await t.shot('16-live-commands-group');
			await t.type(box, 'cle');
			await t.until('all again, where the group has no match', `${names}.join() === '/clear' && document.querySelector('.suggestion-tabs').hidden`);
			await clear();
			await t.type(box, '/');
			await t.until('all, each time it opens', `${tabs}.startsWith('*All,') && ${names}.length === 127`);
			await t.type(box, 'gr');
			await t.until('what is typed', `${names}.join() === '/grilling'`);
			await t.shot('16-live-commands-typed');
			// A tap, by a finger: the box keeps the focus, and with it the keyboard.
			const at = await t.eval(`(() => { const r = document.querySelector('.suggestion-item').getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; })()`);
			await t.command('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
			await t.command('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
			await t.until('the pick in the box', `${value} === '/grilling '`);
			if (await t.eval(`!!document.querySelector('.suggestion-container') || document.activeElement !== document.querySelector(${JSON.stringify(box)})`)) throw new Error('the list stayed, or the box lost the focus');
			await clear();
			await t.type(box, '/');
			await t.until('the picked one leads its scope', `${names}[1] === '/grilling'`);
			await key('ArrowDown');
			await key('Enter');
			await t.until('Enter picks', `${value} === '/grilling '`);
			if ((await t.eval('window.__posted')).some((m) => req(m)?.t === 'session.prompt')) throw new Error('Enter sent the prompt while the list was open');
			await clear();
			await t.type(box, '/new');
			await t.until('an alias finds it', `${names}.join() === '/clear'`);
			await key('Escape');
			await t.until('Escape closes', `!document.querySelector('.suggestion-container') && ${value} === '/new'`);
			await clear();
			await t.type(box, 'see /');
			await t.type(box, 'etc or @');
			if (await t.eval(`!!document.querySelector('.suggestion-container')`)) throw new Error('a list for a slash that starts nothing');
			await clear();
			// The keyboard up, in landscape: little room, and the list keeps to it.
			await t.size(880, 300);
			await t.type(box, '/');
			await t.until('the list', `${names}.length === 127`);
			await over('landscape');
			await t.shot('16-live-commands-landscape');
		},
	},
	{
		// Codex's: skills after a `$`, anywhere in the prompt, and its own commands after a `/`.
		name: 'live-commands-codex',
		attention: 'idle',
		make() {
			const f = p3snap();
			const skills = ['grilling', 'github-explore', 'review'].map((name) => ({ insert: `$${name}`, label: name, detail: `What ${name} does`, scope: 'user', kind: 'skill' }));
			const own = [['compact', 'Summarize the conversation to free up context'], ['rename', 'Name the thread', '<name>'], ['review', 'Review the uncommitted changes, or what the instructions ask', '[instructions]']].map(([name, detail, hint]) => ({ insert: `/${name}`, label: name, detail, scope: 'builtin', kind: 'builtin', ...(hint ? { hint } : {}) }));
			return { ...f, commands: [...skills, { insert: '$openai-docs', label: 'openai-docs', scope: 'builtin', kind: 'skill' }, ...own], snap: { ...f.snap, agent: 'codex', turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
		},
		async run(t) {
			const box = '.herdr-native-prompt-box textarea';
			const rows = `[...document.querySelectorAll('.suggestion-item')].map((e) => e.querySelector('.herdr-prompt-suggestion-name').textContent + ' · ' + e.querySelector('.herdr-prompt-suggestion-chip').textContent).join()`;
			const value = `document.querySelector(${JSON.stringify(box)}).value`;
			await t.until('the prompt box', `!!document.querySelector(${JSON.stringify(box)})`);
			await t.type(box, '/');
			await t.until('the commands alone', `${rows} === '/compact · Built-in,/rename <name> · Built-in,/review [instructions] · Built-in'`);
			await t.shot('16-live-commands-codex');
			await t.eval(`(() => { const e = document.querySelector(${JSON.stringify(box)}); e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
			await t.type(box, 'Look at it with $');
			await t.until('the skills alone', `${rows} === '$github-explore · User skill,$grilling · User skill,$review · User skill,$openai-docs · Bundled skill'`);
			await t.shot('16-live-commands-codex-skills');
			await t.type(box, 'gri');
			await t.until('what is typed', `${rows} === '$grilling · User skill'`);
			await t.click('.suggestion-item');
			await t.until('the pick in the sentence', `${value} === 'Look at it with $grilling '`);
		},
	},
	{
		// Claude's own turn is over and its subagent and commands go on: the terminal says `working`, the page is at
		// rest. What runs is listed over the box, and opens.
		name: 'live-background',
		attention: 'working',
		make() {
			const f = p3snap();
			const pick = (current, ids) => ({ current: { id: current, label: current }, options: ids.map((id) => ({ id, label: id })), scopes: ['session', 'default'], enabled: true });
			const info = { ...f.snap.info, agent: 'claude-code', model: pick('Opus', ['Opus', 'Sonnet']), effort: pick('high', ['low', 'high']), context: { used: 124_000, window: 1_000_000, warn: false } };
			const tool = (id, name, input, more = {}) => ({ key: `t:${id}`, kind: 'tool', id, name, input, result: 'started', status: 'running', notification: null, report: null, ...more });
			const latest = (id, name, input) => ({ kind: 'tool', id, name, input, result: null, status: 'pending', notification: null, report: null });
			const entries = [
				text('x:a', 'I have started a subagent on the docs and a watcher on the build. Ask me anything meanwhile.'),
				tool('c1', 'Agent', { description: 'Read the docs on the wire format' }, { subagent: { running: true, calls: 14, facts: { model: 'claude-haiku-5-5', effort: 'high', tokens: 26_263, startedAt: '2026-12-12T10:01:00.000Z', at: '2026-12-12T10:03:22.000Z' }, latest: latest('s9', 'Read', { file_path: '/w/docs/protocol/session-subscriptions.md' }) } }),
				tool('c2', 'Bash', { command: 'npm run watch -- --project apps/ui --reporter dot' }),
				tool('c3', 'Agent', { description: 'Look for places that read the old field' }, { subagent: { running: true, calls: 1, latest: null } }),
			];
			const own = (n) => [{ id: 'sub1', n: 1, live: true, prompt: 'Read the docs on the wire format and say what a client must hold.', headings: [], entries: Array.from({ length: n }, (_, i) => text(`x:s${i}`, `Step ${i + 1}: the snapshot carries the whole session, and each patch what changed since.`)) }];
			const jobs = [
				{ id: 'b1', kind: 'command', title: 'Build on every change', callId: 'c2', startedAt: '2026-12-12T10:02:00.000Z' },
				{ id: 'a1', kind: 'agent', title: 'Read the docs on the wire format', callId: 'c1', startedAt: '2026-12-12T10:01:00.000Z' },
				{ id: 'a2', kind: 'agent', title: 'Look for places that read the old field', callId: 'c3', startedAt: '2026-12-12T10:03:00.000Z' },
				{ id: 'b0', kind: 'command', title: 'One from before the turns held' },
			];
			const lines = (n) => Array.from({ length: n }, (_, i) => `[watch] build ${i + 1} finished in ${120 + i} ms`).join('\n');
			return {
				...f,
				answers: { c1: [{ running: true, turns: own(2), calls: 14, facts: { model: 'claude-haiku-5-5', effort: 'high', tokens: 26_263, startedAt: '2026-12-12T10:01:00.000Z', at: '2026-12-12T10:03:22.000Z' } }, { running: true, turns: own(3) }, { running: false, turns: own(3), calls: 15, facts: { model: 'claude-haiku-5-5', effort: 'high', tokens: 27_100, startedAt: '2026-12-12T10:01:00.000Z', at: '2026-12-12T10:03:22.000Z' } }], c2: [{ running: true, text: lines(40) }, { running: false, text: lines(41) }] },
				context: { id: 'r1', model: 'claude-opus-5-5', used: '124k', window: '1m', percent: '12%', categories: [{ name: 'System prompt', tokens: '2.4k', share: '0.2%' }, { name: 'Messages', tokens: '98k', share: '9.8%' }, { name: 'Free space', tokens: '876k', share: '87.6%' }] },
				snap: { ...f.snap, agent: 'claude-code', info, rows: [], resting: true, jobs, turns: [{ ...f.snap.turns.at(-1), id: 'u-bg', live: false, outcome: 'completed', entries }] },
			};
		},
		async run(t) {
			const press = presser(t, 'touch');
			await t.until('what runs, in one line', `document.querySelector('.herdr-native-jobs .herdr-native-plan-line')?.textContent === 'Running·2 subagents, 2 commands'`);
			if (await t.eval(`!document.querySelector('.herdr-native-prompt-stop').classList.contains('herdr-is-hidden')`)) throw new Error('Stop shows though the turn is over');
			await t.shot('17-live-background');
			await press('.herdr-native-jobs summary');
			const rows = `[...document.querySelectorAll('.herdr-native-job')].map((el) => [el.querySelector('.herdr-native-job-title').textContent, el.querySelector('.herdr-native-job-activity')?.textContent ?? '', el.tagName].join('|')).join(' / ')`;
			if (!(await t.eval(`document.querySelector('.herdr-native-job-facts').textContent === 'Haiku 5.5 · high · 26.3k tokens · 14 calls'`))) throw new Error('the subagent’s facts');
			const want = ['Read the docs on the wire format|Read /w/docs/protocol/session-subscriptions.md|BUTTON', 'Look for places that read the old field|Starting|BUTTON', 'One from before the turns held||DIV', 'Build on every change|npm run watch -- --project apps/ui --reporter dot|BUTTON'].join(' / ');
			await t.until('a row for each', `${rows} === ${JSON.stringify(want)}`);
			const small = await t.eval(`[...document.querySelectorAll('button.herdr-native-job')].filter((el) => el.getBoundingClientRect().height < 44).length + (document.documentElement.scrollWidth > innerWidth ? 100 : 0)`);
			if (small) throw new Error(`rows too small to tap, or the page is wider than the screen: ${small}`);
			if (await t.eval(`[...document.querySelectorAll('.herdr-native-turns .herdr-native-subagent')].some((el) => el.getClientRects().length)`)) throw new Error('the turn says again what the list says');
			await t.shot('17-live-background-list');

			await press('.herdr-native-job');
			await t.until('the subagent’s own conversation', `document.querySelectorAll('.herdr-subagent-turns .herdr-native-turn').length === 1 && /Step 2/.test(document.querySelector('.herdr-subagent-turns').textContent)`);
			await t.until('it goes on', `/Step 3/.test(document.querySelector('.herdr-subagent-turns').textContent)`, 6000);
			await t.until('its end, with how long it worked', `document.querySelector('.herdr-subagent-status').textContent === 'Worked 2m 22s · Haiku 5.5 · high · 27.1k tokens · 15 calls'`, 6000);
			await t.shot('17-live-background-subagent');
			// The app's Back closes it, as the button does.
			await t.posted('a window is open', (m) => m.t === 'overlay' && m.open === true);
			await t.eval(`window.gjetrBridge.onmessage({ data: '{"v":1,"t":"back"}' })`);
			await t.until('it closes', `!document.querySelector('.herdr-subagent-modal')`);
			await t.posted('it is closed', (m) => m.t === 'overlay' && m.open === false);
			await press('.herdr-native-job', 3);
			await t.until('what the command printed', `/build 40 finished/.test(document.querySelector('.herdr-job-output')?.textContent ?? '')`);
			await t.shot('17-live-background-command');
			await t.until('its end', `document.querySelector('.herdr-subagent-status').textContent === 'Ended' && /build 41/.test(document.querySelector('.herdr-job-output').textContent)`, 6000);
			await press('.modal-close-button');
			await t.until('it closes', `!document.querySelector('.herdr-subagent-modal')`);
			await press('.herdr-native-jobs summary');

			// At rest: the model can be changed, the context asked for, and a prompt starts a turn.
			await press(BOX);
			// The list over the box is part of it: opening a list or a job folds nothing.
			const open = `getComputedStyle(document.querySelector('.herdr-native-prompt-bar-slot')).display !== 'none'`;
			await t.until('the box opens', open);
			await press('.herdr-native-jobs summary');
			await sleep(900);
			if (!(await t.eval(open))) throw new Error('the box folded when the list was opened');
			await press('.herdr-native-job');
			await t.until('the window', `!!document.querySelector('.herdr-subagent-modal')`);
			await press('.modal-close-button');
			await t.until('it closes at the first press, while it is still being read', `!document.querySelector('.herdr-subagent-modal')`);
			await sleep(900);
			if (!(await t.eval(open))) throw new Error('the box folded when a job was opened and closed');
			await t.shot('17-live-background-box');
			await press('.herdr-native-jobs summary');
			await t.until('the pickers', `!!document.querySelector('.herdr-native-session-model:not([disabled])')`);
			await press('.herdr-native-session-context');
			await t.posted('/context', (m) => req(m)?.t === 'session.prompt' && m.body.text === '/context' && m.body.when === 'now');
			await t.until('the breakdown', `/98k/.test(document.querySelector('.herdr-native-context-popover, .menu, .popover')?.textContent ?? '')`);
			await t.shot('17-live-background-context');
			await press({ x: 10, y: 10 });
			await t.type(BOX, 'And how many clients are there?');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt, straight in', (m) => req(m)?.t === 'session.prompt' && m.body.when === 'now' && m.body.text === 'And how many clients are there?');
		},
	},
	{
		// A host that does not answer it (an older one): nothing is offered, and the prompt goes as it is typed.
		name: 'live-commands-none',
		attention: 'idle',
		make() {
			const f = p3snap();
			return { ...f, snap: { ...f.snap, turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
		},
		async run(t) {
			await t.until('the prompt box', '!!document.querySelector(".herdr-native-prompt-box textarea")');
			await t.type('.herdr-native-prompt-box textarea', '/compact');
			await t.posted('asked', (m) => req(m)?.t === 'session.complete');
			if (await t.eval(`!!document.querySelector('.suggestion-container')`)) throw new Error('a list out of nothing');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt', (m) => req(m)?.t === 'session.prompt' && m.body.text === '/compact');
		},
	},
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
			await t.until('the live turn finishes from the script', '/The tests pass now/.test([...document.querySelectorAll(".herdr-native-turn")].at(-1).textContent)', 8000);
			await t.shot('12-live-claude-working');
			// Working: Stop interrupts; a typed prompt waits in the host's queue (ADR-0010).
			await t.until('Stop shows while the agent works', '!document.querySelector(".herdr-native-prompt-stop")?.classList.contains("herdr-is-hidden")');
			await t.click('.herdr-native-prompt-stop');
			await t.posted('interrupt', (m) => req(m)?.t === 'session.interrupt');
			await t.type(BOX, 'Then run the linter too');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt, for the host to hold', (m) => req(m)?.t === 'session.prompt' && m.body.when === 'queue' && m.body.text === 'Then run the linter too');
			await t.until('the prompt is held as a queued row', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			await t.shot('12-live-claude-queued');
			if (await sentItself(t)) throw new Error('the page sent a queued prompt itself');
			// A second one, discarded on its row: the host's queue drops it.
			await t.type(BOX, 'And this one, never mind');
			await t.click('.herdr-native-prompt-send');
			await t.until('both are held', 'document.querySelectorAll(".herdr-native-queue-row").length === 2');
			await t.eval('document.querySelectorAll(".herdr-native-queue-discard")[1].click()');
			await t.posted('discard', (m) => req(m)?.t === 'session.queue' && m.body.action === 'discard');
			await t.until('one row is left', 'document.querySelectorAll(".herdr-native-queue-row").length === 1');
			// The turn ends: the host sends the row, and its sent row and turn come back. The page sends nothing.
			await t.eval('window.__fake.term("done")');
			await t.until('the queue empties', 'document.querySelectorAll(".herdr-native-queue-row").length === 0', 6000);
			await t.until('the queued prompt starts a turn', '[...document.querySelectorAll(".herdr-native-turn")].some((el) => el.textContent.includes("Then run the linter too"))', 6000);
			if (await sentItself(t)) throw new Error('the page sent a queued prompt itself');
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
		// Model and effort in one card: right above the prompt box and narrow, on a phone and in a wide window.
		name: 'claude-settings',
		attention: 'idle',
		make() {
			const f = p3snap();
			const pick = (current, ids) => ({ current: { id: current, label: current }, options: ids.map((id) => ({ id, label: id })), scopes: ['session', 'default'], enabled: true });
			const info = { ...f.snap.info, agent: 'claude-code', model: pick('Opus', ['Opus', 'Sonnet', 'Haiku', 'Fable']), effort: pick('high', ['low', 'medium', 'high', 'xhigh', 'max', 'auto']) };
			return { ...f, snap: { ...f.snap, agent: 'claude-code', info, turns: f.snap.turns.map((x) => ({ ...x, live: false })) } };
		},
		async run(t) {
			const item = (text) => `[...document.querySelectorAll('.menu-item')].find((e) => e.textContent.trim().startsWith('${text}'))`;
			const check = async (where) => {
				await t.click('.herdr-native-session-model');
				await t.until('the card', '!!document.querySelector(".menu.is-card")');
				const got = await t.eval(`(() => {
					const m = document.querySelector('.menu').getBoundingClientRect(), b = (document.querySelector('.herdr-native-prompt-card') ?? document.querySelector('.herdr-native-prompt-box')).getBoundingClientRect();
					const [one, all] = ['This session', 'Default'].map((x) => [...document.querySelectorAll('.menu-item')].find((e) => e.textContent.startsWith(x)).getBoundingClientRect());
					return { width: m.width, gap: b.top - m.bottom, left: m.left - b.left, right: b.right - m.right, top: m.top, row: one.top === all.top };
				})()`);
				if (got.width > 300 || got.gap < 4 || got.gap > 16 || got.left < -1 || got.right < -1 || got.top < 0 || !got.row) throw new Error(`${where}: ${JSON.stringify(got)}`);
			};
			await t.until('the picker', '!!document.querySelector(".herdr-native-session-model:not([disabled])")');
			await check('a phone');
			await t.shot('12-live-claude-settings');
			await t.eval(`${item('Default')}.click()`);
			await t.until('what a default does', '/default for new sessions, in the terminal too/.test(document.querySelector(".menu.is-card")?.textContent ?? "")');
			await t.shot('12-live-claude-settings-default');
			await t.eval(`${item('Sonnet')}.click()`);
			await t.posted('the default', (m) => req(m)?.t === 'session.setting' && m.body.setting === 'model' && m.body.value === 'Sonnet' && m.body.scope === 'default');
			await t.until('the picker again', '!!document.querySelector(".herdr-native-session-model:not([disabled])")');
			await t.size(1280, 800);
			await check('a wide window');
			if (!(await t.eval(`${item('This session')}.classList.contains('mod-checked')`))) throw new Error('the default was still on when the card opened again');
			await t.shot('12-live-claude-settings-wide');
			await t.eval('document.querySelector(".menu-backdrop").click()');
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
			await t.type(BOX, 'Write a haiku about sheep');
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
			if (got !== 'melange light compact square l #f1f1f1 0px true') throw new Error(`the page did not follow its address: ${got}`);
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

/** `/gjetr-image/…` as the shell serves it: the case's files, 404 for the rest. */
function image({ pathname }) {
	const file = IMAGE_FILES[decodeURIComponent(pathname.split('/')[3] ?? '')];
	return file ? { type: 'image/webp', body: readFileSync(join(here, '../../images', file)) } : null;
}

await runCases(CASES, async (t, c) => {
	const fixture = { ...c.make(), attention: c.attention };
	if (c.images) await t.route('*/gjetr-image/*', image);
	await t.fake('fake-bridge', fixture);
	await t.open('native', `embed=1&live=1&${c.query ?? 'theme=natt'}&addr=${fixture.snap.addr}`);
	await c.run(t);
	const missing = await t.eval('[...document.querySelectorAll("[data-missing-icon]")].map((e) => e.dataset.missingIcon)');
	if (missing.length) throw new Error(`icons missing from the bundle: ${[...new Set(missing)].join(', ')}`);
});
