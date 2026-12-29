// The real UI bundle against a real host: this checkout's `gjetr serve` on an hc core of its own with stand-ins for
// agents, and the pages in headless Chromium with this script as the app between them (testing/app-link.mjs). It
// proves the whole way there and back: what hc and a transcript say reaches the page, and what the reader does
// reaches the terminal and the host. Nothing of this machine's is touched (testing/own-host.mjs says how).
//   node host-live.mjs [case-prefix]      (after `node build.mjs`; needs hc and bubblewrap)
//   node host-live.mjs --fake             against `gjetr serve --fake`: the cases that need no hc core
import { runCases } from './testing/harness.mjs';
import { openApp } from './testing/app-link.mjs';
import { enterSandbox, startHost } from './testing/own-host.mjs';
import { say } from './testing/stand-in.mjs';

const fake = process.argv.includes('--fake');
if (!fake) await enterSandbox();

const TURNS = 60;
const session = (t, addr) => t.app(app.session(addr)).then(() => t.open('native', `embed=1&live=1&theme=natt&addr=${addr}`));
const shell = (t, page) => t.app(app.shell(page)).then(() => t.open(page, 'embed=1&live=1'));
const drawn = 'document.querySelectorAll(".herdr-native-turn").length';
const says = (text) => `document.querySelector("#session").textContent.includes(${JSON.stringify(text)})`;

/** `real`: needs the hc core and its stand-ins. */
const CASES = [
	{
		name: 'agents',
		async run(t) {
			await shell(t, 'agents');
			const want = fake ? [...app.terms.values()].filter((x) => x.isAgent).map((x) => x.addr) : Object.values(host.terminals).map((x) => x.address);
			await t.until('a row for each of the host\'s agents, and no other', `[...document.querySelectorAll('.gj-panel-list .gj-row[data-key]')].map((r) => r.dataset.key).sort().join() === ${JSON.stringify(want.map((a) => `term:${a}`).sort().join())}`);
		},
	},
	{
		name: 'session',
		async run(t) {
			// The fake host's t5 is a Claude session read from fixtures/conversation.
			await session(t, fake ? 't5' : host.terminals.parser.address);
			await t.until('its turns', fake ? `${drawn} >= 1` : `${drawn} >= 10 && ${says(`Answer ${TURNS} from parser.`)}`);
		},
	},
	{
		name: 'transcript-grows',
		real: true,
		async run(t) {
			await session(t, host.terminals.parser.address);
			await t.until('its turns', says(`Answer ${TURNS} from parser.`));
			say(host.terminals.parser.transcript, 'assistant', 'A line written while the page looks.');
			await t.until('the line', says('A line written while the page looks.'));
		},
	},
	{
		name: 'earlier-turns',
		real: true,
		async run(t) {
			await session(t, host.terminals.parser.address);
			await t.until('the newest turns', `${drawn} >= 10`);
			const before = await t.eval(drawn);
			if (await t.eval(says(`Question ${TURNS - before} to parser`))) throw new Error('the earlier turns are there already');
			await t.eval('document.querySelector(".herdr-native-turns").scrollTop = 0');
			await t.click('.herdr-native-earlier-load');
			await t.until('a page in front, in order', `${drawn} > ${before} && ${says(`Question ${TURNS - before} to parser`)}`);
			const order = await t.eval('[...document.querySelectorAll(".herdr-native-turn")].map((e) => Number(/Question (\\d+) to/.exec(e.textContent)[1]))');
			if (order.some((n, i) => i && n !== order[i - 1] + 1)) throw new Error(`the turns are drawn as ${order.join(' ')}`);
		},
	},
	{
		name: 'prompt',
		real: true,
		async run(t) {
			const { address, screen } = host.terminals.notes;
			let rows = null;
			const states = [];
			const stop = app.link.on(({ header, body }) => {
				if (header.sub > 0 && body?.rows) states.push(...(rows = body.rows).map((r) => r.state));
			});
			await session(t, address);
			await t.until('its turns', `${drawn} >= 1`);
			await t.type('.herdr-native-prompt-input', 'Say what you hear');
			await t.click('.herdr-native-prompt-send');
			await t.posted('the prompt', (m) => m.t === 'req' && m.body.t === 'session.prompt' && m.body.text === 'Say what you hear');
			await t.until('the agent\'s answer', says('The stand-in heard: Say what you hear'), 8000);
			if (!screen().includes('> Say what you hear')) throw new Error(`not in the terminal: ${screen()}`);
			await t.until('the box is empty and nothing waits', 'document.querySelector(".herdr-native-prompt-input").value === "" && !document.querySelector(".herdr-native-queue-row")');
			stop();
			if (!states.length || rows.length) throw new Error(`the prompt's row did not settle: ${JSON.stringify({ states, rows })}`);
		},
	},
	{
		// A skill in Claude's own folder on the machine is offered after a `/`, and picked and sent it reaches the terminal.
		name: 'commands',
		real: true,
		async run(t) {
			await session(t, host.terminals.notes.address);
			await t.until('its turns', `${drawn} >= 1`);
			await t.type('.herdr-native-prompt-input', '/lis');
			await t.until('the skill, with what it does', '[...document.querySelectorAll(".suggestion-item")].some((e) => /^\\/listen/.test(e.textContent) && /Hear what is said/.test(e.textContent))');
			await t.click('.suggestion-item');
			await t.type('.herdr-native-prompt-input', 'to this');
			await t.click('.herdr-native-prompt-send');
			await t.until('the agent\'s answer', says('The stand-in heard: /listen to this'), 8000);
		},
	},
	{
		name: 'host-setting',
		async run(t) {
			await shell(t, 'settings');
			const tap = (on) => `document.querySelector('[data-switch=requireTap]:not([disabled])')?.getAttribute('aria-checked') === '${on}'`;
			await t.click('[data-section=calls]');
			await t.until('the host\'s value: no tap required', tap(false));
			await t.click('[data-switch=requireTap]');
			await t.until('the host has it, and the page has it from the host', tap(true));
			if (app.settings()?.requireTap !== true) throw new Error('the host did not say so');
			if (!fake && host.settings().requireTap !== true) throw new Error('the host did not store it');
		},
	},
	{
		// The host started its Codex and asked who is logged in; a thread or a turn would be a model's.
		name: 'no-model',
		real: true,
		async run() {
			const other = host.codexAsked().filter((m) => !['initialize', 'initialized', 'account/read'].includes(m));
			if (other.length) throw new Error(`the host asked Codex for ${other.join(', ')}`);
		},
	},
];

const host = await startHost(fake ? { fake } : { agents: { parser: TURNS, notes: 2 }, skills: { listen: 'Hear what is said' } });
let app;
try {
	app = await openApp(host.endpoint);
	await runCases(CASES.filter((c) => !(fake && c.real)), (t, c) => c.run(t));
} catch (e) {
	console.error(e);
	process.exitCode = 1;
} finally {
	app?.close();
	if (process.exitCode) console.error(`the host's log:\n${host.log()}`);
	await host.stop();
}
