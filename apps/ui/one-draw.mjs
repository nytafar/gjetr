// One draw per frame, in the real bundle: a page that was away gets what waited in one go, as from a WebView
// Android stopped. For each page the same patches come one frame each and all at once, and the page must
//   - draw at most three times for the waiting ones,
//   - end on the same page as one draw each,
//   - keep the reader's place, and a menu that is open.
//   node one-draw.mjs [case-prefix] [--patches 200] [--cpu 1] [--times] [--dist <dir>]      (after `node build.mjs`)
// --times only measures, for a build from before; --cpu slows the processor that many times.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DIST, runCases, sleep } from './testing/harness.mjs';

const here = new URL('.', import.meta.url).pathname;
const { values, positionals } = parseArgs({ allowPositionals: true, options: { patches: { type: 'string', default: '200' }, cpu: { type: 'string', default: '1' }, times: { type: 'boolean', default: false }, dist: { type: 'string', default: DIST } } });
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
		query: 'embed=1&live=1',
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
		query: 'embed=1&live=1&addr=t7',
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

/** The app's end: the first messages when the page is ready, then what is pushed. */
const bridge = (first) => `window.gjetrBridge = { onmessage: null, postMessage(m) { if (JSON.parse(m).t === 'ready') for (const f of ${JSON.stringify(first)}) this.push(f); }, push(m) { const c = new MessageChannel(); c.port1.onmessage = () => this.onmessage({ data: JSON.stringify(m) }); c.port2.postMessage(0); } };`;
/** The page as the reader has it: what is drawn, without the ids a draw makes up. */
const PAGE = (c) => `document.getElementById('${c.root}').innerHTML.replace(/ (id|for|aria-[a-z]+by|aria-controls)="[^"]*"/g, '')`;

/** Opens the page with its first messages, drawn. */
async function load(t, c) {
	await t.command('Emulation.setCPUThrottlingRate', { rate: 1 });
	await t.inject(bridge(c.first));
	await t.open(c.name, c.query);
	await t.until('the whole list', c.drawn);
	await sleep(500);
	await t.command('Emulation.setCPUThrottlingRate', { rate: Number(values.cpu) });
}

/** Sends the patches, a frame each or all at once; how many draws, how long until the last, and the page then. */
async function send(t, c, atOnce) {
	const { draws, ms } = await t.eval(`(async () => {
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
	return { draws, ms, page: await t.eval(PAGE(c)) };
}

/** What the waiting patches cost, sent all at once. */
async function measure(t, c) {
	await load(t, c);
	const { draws, ms } = await send(t, c, true);
	console.log(`${c.name}: ${COUNT} waiting patches, processor ÷ ${values.cpu}: ${draws} draws, ${ms} ms`);
	return draws;
}

const CASES = [
	{
		name: `at most ${MOST} draws`,
		async run(t, c) {
			const draws = await measure(t, c);
			if (draws > MOST) throw new Error(`${draws} draws`);
		},
	},
	{
		name: 'the same page as after one draw each',
		async run(t, c) {
			await load(t, c);
			const together = await send(t, c, true);
			await t.reset();
			await load(t, c);
			const each = await send(t, c, false);
			// Nothing drawn, or drawn together after all, would prove nothing.
			if (each.draws < COUNT / 2) throw new Error(`a frame each came to only ${each.draws} draws`);
			if (each.page !== together.page) throw new Error('the pages differ');
		},
	},
	{
		name: "the reader's place and an open menu",
		async run(t, c) {
			await load(t, c);
			const at = `document.querySelector('${c.scroller}').scrollTop`;
			await t.eval(`${at} = Math.round((document.querySelector('${c.scroller}').scrollHeight) / 3)`);
			await sleep(300);
			if (c.menu) await t.eval(c.menu);
			const [place, menu] = [await t.eval(at), await t.eval(c.open)];
			if (!(place > 0) || (c.menu && menu === null)) throw new Error(`nothing to keep: at ${place}, menu ${menu}`);
			await send(t, c, true);
			const after = await t.eval(at);
			if (Math.abs(after - place) > 1) throw new Error(`the reader was moved: ${place} -> ${after}`);
			if ((await t.eval(c.open)) !== menu) throw new Error('the menu closed or changed');
		},
	},
];

const pages = [lists('agents'), lists('workspace'), native()];
const cases = pages.flatMap((c) => (values.times ? [{ name: 'times', run: measure }] : CASES).map(({ name, run }) => ({ name: `${c.name}: ${name}`, run: (t) => run(t, c) })));
await runCases(cases, (t, { run }) => run(t), { only: positionals[0] ?? '', dist: resolve(values.dist) });
