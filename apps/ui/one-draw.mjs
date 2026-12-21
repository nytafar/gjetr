// One draw per frame, in the real bundle: a page that was away gets what waited in one go, as from a WebView
// Android stopped. For each page the same patches come one frame each and all at once, and the page must
//   - draw at most three times for the waiting ones,
//   - end on the same page as one draw each,
//   - keep the reader's place, and a menu that is open.
//   node one-draw.mjs [--patches 200] [--cpu 1] [--times] [--dist <dir>]      (after `node build.mjs`)
// --times only measures and fails on nothing, for a build from before; --cpu slows the processor that many times.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { openChromium, sleep } from './cdp.mjs';

const here = new URL('.', import.meta.url).pathname;
const { values } = parseArgs({ options: { patches: { type: 'string', default: '200' }, cpu: { type: 'string', default: '1' }, times: { type: 'boolean', default: false }, dist: { type: 'string', default: join(here, 'dist') } } });
const COUNT = Number(values.patches);
const MOST = 3;
const json = (path) => JSON.parse(readFileSync(join(here, '../../fixtures', path), 'utf8'));

/** The workspace of the fixture with enough agents to scroll, and the patches that waited: one agent each. */
function lists(page) {
	const world = json('bridge/shell/app.world.base.json');
	const sub = json('bridge/shell/app.sub.workspace.json');
	const { parent: _p, lineId: _l, request: _r, ...agent } = sub.m.body.terms.find((t) => t.isAgent);
	const terms = Array.from({ length: 40 }, (_, i) => ({ ...agent, addr: `t${i}`, name: `agent ${i}`, attention: 'working', statusAt: new Date(world.now - i * 400_000).toISOString() }));
	sub.m.body.terms = terms;
	const patches = Array.from({ length: COUNT }, (_, i) => ({
		v: 1, t: 'sub',
		m: { t: 'sub.patch', epoch: sub.m.epoch, rev: sub.m.rev + 1 + i, body: { terms: [{ ...terms[(i * 7) % 40], name: `agent ${(i * 7) % 40} · ${i}`, attention: i % 3 ? 'done' : 'working', statusAt: new Date(world.now - i * 1000).toISOString() }] } },
	}));
	return {
		name: page,
		url: `${page}.html?embed=1&live=1`,
		first: [{ ...json('bridge/shell/app.prefs.json'), preset: 'recent', machine: null, display: 'screen' }, world, sub],
		patches,
		drawn: "document.querySelectorAll('.gj-row').length >= 40",
		root: 'stage',
		scroller: '.gj-panel-list',
		// A row's menu, as a right click opens it.
		menu: "[...document.querySelectorAll('.gj-row[data-key]')].at(12).dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'mouse' }))",
		open: "document.querySelector('.gj-sheet')?.textContent ?? null",
	};
}

/** The session of the fixture made long, and its last turn growing. */
function native() {
	const { header, body } = json('protocol3/valid/host.sub.snap.session.json');
	const turns = Array.from({ length: 20 }, (_, i) => ({ ...structuredClone(body.turns[i % body.turns.length]), id: `x${i}`, n: i + 1 }));
	const last = turns.at(-1);
	last.live = true;
	const order = [...last.entries.map((e) => e.key), 'grown'];
	const sub = (t, rev, b) => ({ v: 1, t: 'sub', m: { t, epoch: header.epoch, rev, body: b } });
	return {
		name: 'native',
		url: 'native.html?embed=1&live=1&addr=t7',
		first: [{ v: 1, t: 'term', attention: 'working', link: true, name: 'demo' }, sub('sub.snap', 1, { ...body, turns, pending: null })],
		patches: Array.from({ length: COUNT }, (_, i) =>
			sub('sub.patch', 2 + i, {
				turns: [
					{ id: last.id, set: [{ key: 'grown', kind: 'text', messageId: 'grown', text: `Line **${i}**. ${'word '.repeat(5 + (i % 400))}` }], order },
					// Now and then a new turn, after which the last one goes on growing.
					...(i % 50 === 49 ? [{ id: `new${i}`, full: { ...structuredClone(body.turns[0]), id: `new${i}`, n: 100 + i } }] : []),
				],
			}),
		),
		drawn: "document.querySelectorAll('.herdr-native-turn').length >= 20",
		root: 'session',
		scroller: '.herdr-native-turns',
		menu: null,
		open: 'null',
	};
}

const BRIDGE = `window.gjetrBridge = { onmessage: null, posted: [], postMessage(m) { this.posted.push(JSON.parse(m)); }, push(m) { const c = new MessageChannel(); c.port1.onmessage = () => this.onmessage({ data: JSON.stringify(m) }); c.port2.postMessage(0); } };`;
/** The page as the reader has it: what is drawn, without the ids a draw makes up. */
const PAGE = (c) => `document.getElementById('${c.root}').innerHTML.replace(/ (id|for|aria-[a-z]+by|aria-controls)="[^"]*"/g, '')`;

const { page, evaluate, errors, close } = await openChromium();
let failed = 0;
const check = (what, ok) => {
	if (values.times) return;
	console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
	if (!ok) failed++;
};
try {
	await page('Page.addScriptToEvaluateOnNewDocument', { source: BRIDGE });
	const load = async (c) => {
		await page('Emulation.setCPUThrottlingRate', { rate: 1 });
		await page('Page.navigate', { url: `file://${resolve(values.dist)}/${c.url}` });
		await sleep(600);
		await evaluate(`for (const m of ${JSON.stringify(c.first)}) window.gjetrBridge.push(m)`);
		for (let i = 0; !(await evaluate(c.drawn)); i++) {
			if (i > 50) throw new Error(`${c.name}: never drawn`);
			await sleep(100);
		}
		await sleep(500);
		await page('Emulation.setCPUThrottlingRate', { rate: Number(values.cpu) });
	};
	/** Sends the patches, a frame each or all at once; how many draws, and how long until the last. */
	const send = (c, atOnce) =>
		evaluate(`(async () => {
			const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
			let draws = 0, last = performance.now();
			// A picture that finishes loading marks itself; that is not a draw.
			const picture = (r) => r.target.classList?.contains('herdr-native-image');
			const seen = new MutationObserver((rs) => { if (rs.every(picture)) return; draws++; last = performance.now(); });
			seen.observe(document.getElementById('${c.root}'), { childList: true, subtree: true, characterData: true });
			const start = performance.now();
			for (const m of ${JSON.stringify(c.patches)}) { window.gjetrBridge.push(m); if (!${atOnce}) await frame(); }
			do await new Promise((r) => setTimeout(r, 100)); while (performance.now() - last < 1000);
			seen.disconnect();
			return { draws, ms: Math.round(last - start) };
		})()`);
	for (const c of [lists('agents'), lists('workspace'), native()]) {
		await load(c);
		const all = await send(c, true);
		console.log(`${c.name}: ${COUNT} waiting patches, processor ÷ ${values.cpu}: ${all.draws} draws, ${all.ms} ms`);
		const atOnce = await evaluate(PAGE(c));
		if (values.times) continue;
		check(`${c.name}: at most ${MOST} draws`, all.draws <= MOST);
		await load(c);
		const each = await send(c, false);
		// Nothing drawn, or drawn together after all, would prove nothing.
		check(`${c.name}: one draw each is many draws`, each.draws >= COUNT / 2);
		check(`${c.name}: the same page as after one draw each (${each.draws} draws)`, (await evaluate(PAGE(c))) === atOnce);

		// The reader is somewhere in the middle, with a menu open.
		await load(c);
		const at = `document.querySelector('${c.scroller}').scrollTop`;
		await evaluate(`${at} = Math.round((document.querySelector('${c.scroller}').scrollHeight) / 3)`);
		await sleep(300);
		if (c.menu) await evaluate(c.menu);
		const [place, menu] = [await evaluate(at), await evaluate(c.open)];
		await send(c, true);
		const after = await evaluate(at);
		check(`${c.name}: the reader's place (${Math.round(place)} → ${Math.round(after)})`, place > 0 && Math.abs(after - place) <= 1);
		if (c.menu) check(`${c.name}: the open menu`, menu !== null && (await evaluate(c.open)) === menu);
	}
	for (const e of errors()) check(`console: ${e}`, false);
} finally {
	await close();
}
if (failed) process.exit(1);
