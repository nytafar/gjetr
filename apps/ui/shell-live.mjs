// The shell pages in live mode (design 07, F3a) against the phone app's end of the shell bridge, faked in the
// page (testing/fake-shell.js) and fed fixtures/bridge/shell: the agents panel, the workspace panel and the
// settings page as the app loads them, in headless Chromium at a phone's size. Checks what the reader sees
// and what the page posts the app, takes a screenshot of each case into shots/, and fails on a console error.
//   node shell-live.mjs [case-prefix] [--no-shots]      (after `node build.mjs`; CHROMIUM=/path to pick the browser)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCases, sleep } from './testing/harness.mjs';

const fixtures = new URL('../../fixtures/bridge/shell', import.meta.url).pathname;
const fixture = (name) => JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8'));

/** The fixture's world with more machines than the chip row has room for. */
function manyMachines() {
	const w = fixture('app.world');
	for (const name of ['xl', 'vps', 'nas', 'pi', 'build-01', 'lab']) w.machines.push({ name, state: 'connected' });
	return w;
}

const CASES = [
	{
		name: 'agents',
		page: 'agents',
		async run(t) {
			// desktop is picked: its two agents and the Chief of Staff.
			await t.until('the rows', 'document.querySelectorAll(".gj-panel-list .gj-row[data-key]").length === 3');
			if ((await t.eval('document.documentElement.dataset.mode')) !== 'light') throw new Error('the app said day');
			if ((await t.eval('document.documentElement.style.fontSize')) !== '115%') throw new Error('text size 115 % not applied');
			await t.until('the remembered arrangement (Space) and machine (desktop)', 'document.querySelector("[data-preset=space]").getAttribute("aria-pressed") === "true" && document.querySelector("[data-machine=desktop]").getAttribute("aria-pressed") === "true"');
			await t.until('the row in the middle is marked', '!!document.querySelector(".gj-row[data-key=\\"term:t7\\"][data-selected]")');
			await t.until('Notifications off shows', '/Notifications off/.test(document.querySelector(".gj-panel-head").textContent)');
			await t.click('[data-machine=all]');
			await t.posted('All machines', (m) => m.t === 'set' && m.name === 'machine' && m.value === null);
			await t.until('the app answers: rows from every machine show their machine', '!!document.querySelector(".gj-row[data-key=\\"term:studio/t3\\"] .gj-machine")');
			await t.click('[data-preset=needs]');
			await t.posted('Needs me', (m) => m.t === 'set' && m.name === 'preset' && m.value === 'needs');
			await t.until('grouped by state', '/Needs you/.test(document.querySelector(".gj-panel-list").textContent)');
			await t.shot('13-shell-agents');
			await t.click('.gj-row[data-key="term:t12"]');
			await t.posted('open the row', (m) => m.t === 'open' && m.key === 'term:t12');
			await t.click('.gj-cos [data-call]');
			await t.posted('call the Chief of Staff', (m) => m.t === 'call' && m.lineId === 'cos');
			// A long press is the row's menu, the page's own (#34), and the touch that ends it does not also open it.
			const before = (await t.eval('window.__posted')).filter((m) => m.t === 'open').length;
			await t.longPress('.gj-row[data-key="term:studio/t3"]');
			await t.until('the menu', '!!document.querySelector(".gj-sheet [data-act=open]") && !!document.querySelector(".gj-sheet [data-act=stop]")');
			await t.posted('the menu is a page of its own for Back', (m) => m.t === 'depth' && m.depth === 1);
			await sleep(300);
			if ((await t.eval('window.__posted')).filter((m) => m.t === 'open').length !== before) throw new Error('a long press also opened the row');
			await t.shot('13-shell-agents-menu');
			await t.click('.gj-sheet [data-act=unread]');
			await t.posted('mark unread, asked of the host', (m) => m.t === 'req' && m.body.t === 'term.mark' && m.body.addr === 'studio/t3' && m.body.unread === true);
			await t.until('the menu closes', '!document.querySelector(".gj-sheet")');
			await t.posted('and Back is the panel\'s again', (m) => m.t === 'depth' && m.depth === 0);
			// Stop asks first.
			await t.longPress('.gj-row[data-key="term:studio/t3"]');
			await t.click('.gj-sheet [data-act=stop]');
			await t.until('the confirm', '/Stop .*\\?/.test(document.querySelector(".gj-sheet-head").textContent)');
			await t.click('.gj-sheet [data-stop]');
			await t.posted('stop, asked of the host', (m) => m.t === 'req' && m.body.t === 'term.stop' && m.body.how === 'kill' && m.body.addr === 'studio/t3');
			// The app's Back closes a menu.
			await t.longPress('.gj-row[data-key="term:studio/t3"]');
			await t.until('the menu again', '!!document.querySelector(".gj-sheet")');
			await t.eval('window.__fake.send({ v: 1, t: "back" })');
			await t.until('Back closed it', '!document.querySelector(".gj-sheet")');
		},
	},
	{
		name: 'agents-chips-scroll',
		page: 'agents',
		world: manyMachines,
		async run(t) {
			await t.until('the chips', 'document.querySelectorAll(".gj-chip").length === 10');
			await t.posted('where the chips take a sideways drag', (m) => m.t === 'zones' && m.rects.length === 1 && m.rects[0].w > 300 && m.rects[0].h >= 32);
			const zone = (await t.eval('window.__posted')).filter((m) => m.t === 'zones').at(-1).rects[0];
			const chips = await t.eval('(() => { const r = document.querySelector(".gj-chips").getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) }; })()');
			if (zone.x !== chips.x || zone.y !== chips.y) throw new Error(`zone ${JSON.stringify(zone)} is not the chip row ${JSON.stringify(chips)}`);
			// The row keeps its place when the app redraws it.
			await t.eval('document.querySelector(".gj-chips").scrollLeft = 120');
			await t.click('[data-preset=recent]');
			await t.until('the redraw after the app answers', 'document.querySelector("[data-preset=recent]").getAttribute("aria-pressed") === "true"');
			if ((await t.eval('document.querySelector(".gj-chips").scrollLeft')) < 100) throw new Error('the chip row jumped back on redraw');
		},
	},
	{
		name: 'agents-lines-only',
		page: 'agents',
		world: () => fixture('app.world.lines'),
		prefs: () => ({ ...fixture('app.prefs'), machine: null, preset: 'needs', resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the lines as rows', 'document.querySelectorAll(".gj-panel-list .gj-row[data-key]").length === 3');
			// The lines' machines stand in for the workspace's.
			await t.until('chips for desktop and server', 'document.querySelectorAll(".gj-chip").length === 3');
		},
	},
	{
		name: 'workspace',
		page: 'workspace',
		prefs: () => ({ ...fixture('app.prefs'), machine: null, resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the tree', '/vault/.test(document.querySelector(".gj-panel-list").textContent)');
			await t.until('a tab with two terminals has a heading', '/tab 1/.test(document.querySelector(".gj-panel-list").textContent)');
			await t.until('the shell is there', '!!document.querySelector(".gj-row[data-key=\\"term:t9\\"]")');
			await t.shot('13-shell-workspace');
			// New agent is the page's own sheet (#34): from a space, its folder; started, the terminal opens.
			await t.click('[data-new-agent="sp-vault"]');
			await t.until('the sheet with the space\'s folder', 'document.querySelector("#gj-na-folder")?.value === "/home/user/vault"');
			await t.click('.gj-sheet [data-kind=claude]');
			await t.until('Claude is chosen', 'document.querySelector(".gj-sheet [data-kind=claude]").getAttribute("aria-checked") === "true"');
			await t.shot('13-shell-new-agent');
			await t.click('.gj-sheet [data-start]');
			await t.posted('start, asked of the host', (m) => m.t === 'req' && m.body.t === 'term.start' && m.body.agent === 'claude' && m.body.cwd === '/home/user/vault' && m.body.spaceId === 'sp-vault');
			await t.posted('the new terminal opens', (m) => m.t === 'open' && m.key === 'term:studio/t4');
			await t.until('the sheet closes', '!document.querySelector(".gj-sheet")');
			await t.click('.gj-cta[data-new-agent]');
			await t.until('the sheet from the foot, no folder yet, Start off', 'document.querySelector("#gj-na-folder")?.value === "" && document.querySelector(".gj-sheet [data-start]").disabled');
			await t.click('.gj-sheet [data-folder]');
			await t.until('a suggestion fills the folder', 'document.querySelector("#gj-na-folder").value !== "" && !document.querySelector(".gj-sheet [data-start]").disabled');
			await t.click('.gj-sheet [data-cancel]');
			await t.until('Cancel closes it', '!document.querySelector(".gj-sheet")');
			await t.click('[data-notify]');
			await t.posted('the bell on', (m) => m.t === 'set' && m.name === 'notify' && m.value === true);
			await t.click('[data-go=settings]');
			await t.posted('settings', (m) => m.t === 'go' && m.to === 'settings');
			await t.click('.gj-row[data-key="term:t9"]');
			await t.posted('open the shell', (m) => m.t === 'open' && m.key === 'term:t9');
			if (await t.eval('location.pathname.endsWith("settings.html")')) throw new Error('the settings link navigated the page');
		},
	},
	// Usage (design 10): the dock, the gauge and the usage page from the app's `world.usage` and the usage prefs.
	{
		name: 'workspace-usage',
		page: 'workspace',
		world: () => fixture('app.world.usage'),
		prefs: () => ({ ...fixture('app.prefs'), machine: null, resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			// The prefs: the dock is one line at the workspace panel's foot, the open dock side by side with rings.
			await t.until('the folded dock: the three accounts in use, tightest first', 'document.querySelectorAll(".gj-dock[data-look=line] .gj-dock-part").length === 3 && document.querySelector(".gj-dock-part b").textContent === "91"');
			await t.until('the gauge has the dot (work is at 91 %)', '!!document.querySelector(".gj-usebtn:not([data-meter]) .gj-chip-alert[data-level=critical]")');
			await t.until('the agent on the work account is badged', 'document.querySelector("[data-key=\\"term:t7\\"] .gj-use-badge[data-level=critical]")?.textContent === "5h 91 %"');
			await t.shot('13-shell-workspace-usage');
			await t.click('[data-dock-open]');
			await t.until('a tap opens it in the chosen layout and meter', '!!document.querySelector(".gj-u[data-surface=dock][data-layout=side][data-meter=ring]")');
			if ((await t.eval('window.__posted')).some((m) => m.t === 'set' && m.name === 'usageDock')) throw new Error('opening the dock changed the setting');
			await t.shot('13-shell-workspace-usage-open');
			await t.click('[data-dock-fold]');
			await t.until('the chevron folds it again', '!!document.querySelector(".gj-dock[data-look=line]") && !document.querySelector(".gj-u[data-surface=dock]")');
			await t.click('[data-dock-open]');
			await t.click('.gj-dock-title');
			await t.posted('the head opens the usage page', (m) => m.t === 'go' && m.to === 'usage');
			if (await t.eval('location.pathname.endsWith("usage.html")')) throw new Error('the head navigated the page');
			// The dock off: the gauge is the meter of the tightest window.
			await t.eval('window.__fake.send({ ...window.__fake.prefs(), usageDock: "off" })');
			await t.until('no dock, and the gauge is a meter at 91', '!document.querySelector(".gj-dock, .gj-u") && document.querySelector(".gj-usebtn[data-meter] b")?.textContent === "91"');
			await t.shot('13-shell-workspace-usage-gauge');
			await t.click('.gj-usebtn');
			await t.posted('the gauge opens the usage page', (m) => m.t === 'go' && m.to === 'usage');
		},
	},
	{
		name: 'agents-usage',
		page: 'agents',
		world: () => fixture('app.world.usage'),
		prefs: () => ({ ...fixture('app.prefs'), usageSide: 'agents', usageDock: 'lines', usageWhich: 'all', resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('a line per account, all five, at the agents panel’s foot', 'document.querySelectorAll(".gj-panel > .gj-dock[data-look=lines] .gj-dock-acc").length === 5');
			await t.until('the blocked account says so', '/At the limit · usable 15:40/.test(document.querySelector(".gj-dock").textContent)');
			await t.shot('13-shell-agents-usage');
			await t.click('.gj-dock-acc[data-dock-open]');
			await t.until('a tap on an account opens the dock', '!!document.querySelector(".gj-u[data-surface=dock]")');
		},
	},
	{
		name: 'workspace-no-usage',
		page: 'workspace',
		prefs: () => ({ ...fixture('app.prefs'), machine: null, usageDock: 'off', resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the tree', '/vault/.test(document.querySelector(".gj-panel-list").textContent)');
			await t.until('no dock and the plain gauge, though the dock is off', '!document.querySelector(".gj-dock, .gj-u") && !!document.querySelector(".gj-usebtn:not([data-meter])") && !document.querySelector(".gj-usebtn .gj-chip-alert")');
			await t.eval('window.__fake.send({ ...window.__fake.prefs(), usageDock: "open" })');
			await t.until('the dock open but nothing to show: still no dock', '!document.querySelector(".gj-dock, .gj-u") && document.querySelector(".gj-panel-foot .gj-usebtn")');
		},
	},
	{
		name: 'usage-page',
		page: 'usage',
		world: () => fixture('app.world.usage'),
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('every account, side by side with rings, from the prefs', 'document.querySelectorAll(".gj-u[data-surface=page][data-layout=side][data-meter=ring] [data-acc]").length === 5');
			await t.until('where and when it was read', '/from desktop · read 13:01/.test(document.querySelector(".gj-use-top").textContent)');
			await t.until('the host’s problems under it', '/cswap speaks schema 2/.test(document.body.textContent)');
			if (await t.eval('!!document.getElementById("gal")')) throw new Error('the gallery bar is on the app’s page');
			await t.shot('13-shell-usage');
			await t.click('[data-go=back]');
			await t.posted('Back goes to the app', (m) => m.t === 'go' && m.to === 'back');
		},
	},
	{
		name: 'usage-page-old',
		page: 'usage',
		world: () => fixture('app.world.usage.old'),
		prefs: () => ({ ...fixture('app.prefs'), usageDockLayout: 'stacked', meter: 'bar', resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the old picture says so', '/read 13:01 · no link to desktop/.test(document.querySelector(".gj-use-top").textContent) && !!document.querySelector(".gj-use-top > span[data-old]") && !!document.querySelector(".gj-u[data-old]")');
			await t.until('a 5h window that has reset shows – and when', '/reset 16:30/.test(document.body.textContent)');
			await t.shot('13-shell-usage-old');
		},
	},
	{
		name: 'usage-page-none',
		page: 'usage',
		async run(t) {
			await t.until('the page says plainly there is none', '/No usage to show/.test(document.body.textContent) && !document.querySelector(".gj-u")');
			await t.shot('13-shell-usage-none');
		},
	},
	{
		name: 'settings-usage',
		page: 'settings',
		world: () => fixture('app.world.usage'),
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.click('[data-section=usage]');
			await t.until('Settings → Usage, the app’s choices', 'document.querySelector("[data-set=usageNote][data-value=near]")?.getAttribute("aria-pressed") === "true" && document.querySelector("[data-set=meter][data-value=ring]")?.getAttribute("aria-pressed") === "true"');
			if (await t.eval('!!document.querySelector("[data-set=usageBar], [data-set=usageWidgetLayout]")')) throw new Error('the top bar’s or the widget’s choice is in the app’s settings');
			await t.until('the preview: the folded dock from the app’s usage', '!!document.querySelector(".gj-set-usage-preview .gj-dock[data-look=line]")');
			await t.shot('13-shell-settings-usage');
			await t.click('[data-set=usageDock][data-value=open]');
			await t.posted('the dock open', (m) => m.t === 'set' && m.name === 'usageDock' && m.value === 'open');
			await t.until('the preview follows', '!!document.querySelector(".gj-set-usage-preview .gj-u[data-surface=dock]")');
			await t.click('[data-set=usageNote][data-value=off]');
			await t.posted('no usage in the notification', (m) => m.t === 'set' && m.name === 'usageNote' && m.value === 'off');
			await t.click('.gj-set-row[data-go=usage]');
			await t.posted('every account: the usage page', (m) => m.t === 'go' && m.to === 'usage');
		},
	},
	{
		name: 'settings',
		page: 'settings',
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the page', '/Appearance/.test(document.body.textContent) && /Calls/.test(document.body.textContent)');
			await t.until('the notifications (F3b)', '/What is sent/.test(document.body.textContent) && /Stay connected in the background/.test(document.body.textContent)');
			await t.until('the version', '/0\\.3\\.0-alpha\\.8/.test(document.body.textContent)');
			await t.until('Codex opens in the terminal', 'document.querySelector("[data-set=viewCodex][data-value=terminal]").getAttribute("aria-pressed") === "true"');
			await t.shot('13-shell-settings');
			await t.click('[data-set=appearance][data-value=light]');
			await t.posted('Light', (m) => m.t === 'set' && m.name === 'appearance' && m.value === 'light');
			await t.until('day applies', 'document.documentElement.dataset.mode === "light"');
			// The fonts: the app's prefs set them on the page (the fixture's Plex, Literata, Iosevka), and a pick
			// applies at once; the default clears its attribute.
			await t.until('the fonts from the prefs', '["plex", "literata", "iosevka"].join() === [document.documentElement.dataset.fontUi, document.documentElement.dataset.fontRead, document.documentElement.dataset.fontMono].join()');
			await t.click('[data-set=fontUi][data-value=space]');
			await t.posted('Space Grotesk', (m) => m.t === 'set' && m.name === 'fontUi' && m.value === 'space');
			await t.until('Space Grotesk applies', 'document.documentElement.dataset.fontUi === "space" && /^["\']?Space Grotesk/.test(getComputedStyle(document.querySelector(".gj-set-name")).fontFamily)');
			await t.click('[data-set=fontRead][data-value=ui]');
			await t.posted('the reading font is the UI font', (m) => m.t === 'set' && m.name === 'fontRead' && m.value === 'ui');
			await t.until('no reading font attribute', 'document.documentElement.dataset.fontRead === undefined');
			await t.click('[data-set=fontMono][data-value=adwaita]');
			await t.posted('Adwaita Mono', (m) => m.t === 'set' && m.name === 'fontMono' && m.value === 'adwaita');
			await t.until('no mono font attribute', 'document.documentElement.dataset.fontMono === undefined');
			await t.click('[data-step="1"]');
			await t.posted('terminal font 13', (m) => m.t === 'set' && m.name === 'termFont' && m.value === 13);
			await t.click('[data-set=railKeys][data-value="10"]');
			await t.posted('ten keys', (m) => m.t === 'set' && m.name === 'railKeys' && m.value === 10);
			await t.click('[data-set=ind][data-value=dot]');
			await t.posted('the dot', (m) => m.t === 'set' && m.name === 'ind' && m.value === 'dot');
			await t.click('[data-set=terminalEngine][data-value=termlib]');
			await t.posted('the termlib engine', (m) => m.t === 'set' && m.name === 'terminalEngine' && m.value === 'termlib');
			if (await t.eval('/Machine filter|Preview/.test(document.querySelector(".gj-set-nav").textContent)')) throw new Error('a section that is gone is listed');
			await t.click('[data-go=back]');
			await t.posted('back', (m) => m.t === 'go' && m.to === 'back');
		},
	},
	{
		name: 'settings-calls',
		page: 'settings',
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.click('[data-section=calls]');
			await t.until('the host’s and the app’s values', 'document.querySelector("[data-switch=requireTap]").getAttribute("aria-checked") === "true" && document.querySelector("[data-set=parkAfter][data-value=\\"15\\"]").getAttribute("aria-pressed") === "true" && document.querySelector("[data-set=assist][data-value=openApp]").getAttribute("aria-pressed") === "true"');
			await t.until('hold music on, not while working, on the second stream', 'document.querySelector("[data-switch=holdMusicWorking]").getAttribute("aria-checked") === "false" && document.querySelector("[data-set=holdStream][aria-pressed=true]")?.dataset.value === "https://stream.nightride.fm/chillsynth.mp3"');
			await t.shot('13-shell-settings-calls');
			await t.click('[data-switch=requireTap]');
			await t.posted('a tap no longer required, asked of the host', (m) => m.t === 'req' && m.body.t === 'host.setting' && m.body.requireTap === false);
			await t.until('the host’s answer, in the app’s prefs', 'document.querySelector("[data-switch=requireTap]").getAttribute("aria-checked") === "false"');
			await t.click('[data-set=parkAfter][data-value="30"]');
			await t.posted('park after 30 s', (m) => m.t === 'req' && m.body.t === 'host.setting' && m.body.parkAfterSec === 30);
			if ((await t.eval('window.__posted')).some((m) => m.t === 'set' && (m.name === 'requireTap' || m.name === 'parkAfter'))) throw new Error('the host’s settings went as a set');
			await t.click('[data-switch=holdMusicWorking]');
			await t.posted('music while working', (m) => m.t === 'set' && m.name === 'holdMusicWorking' && m.value === true);
			await t.eval('(() => { const i = document.querySelector("[data-keep=stream]"); i.focus(); i.value = "https://radio.example.net/live.mp3"; })()');
			await t.eval('window.__fake.send(window.__fake.prefs())');
			await sleep(200);
			if ((await t.eval('document.querySelector("[data-keep=stream]").value')) !== 'https://radio.example.net/live.mp3') throw new Error('a redraw wiped the address being typed');
			await t.click('[data-stream-use]');
			await t.posted('the own stream', (m) => m.t === 'set' && m.name === 'holdStream' && m.value === 'https://radio.example.net/live.mp3');
			await t.click('[data-set=assist][data-value=callCos]');
			await t.posted('the gesture calls CoS', (m) => m.t === 'set' && m.name === 'assist' && m.value === 'callCos');
			await t.click('[data-go=assistant]');
			await t.posted('Android’s choice of assistant', (m) => m.t === 'go' && m.to === 'assistant');
		},
	},
	{
		name: 'settings-calls-unknown',
		page: 'settings',
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100, requireTap: null, parkAfter: null }),
		async run(t) {
			await t.click('[data-section=calls]');
			await t.until('the host has not said: the switch is off and disabled, and no park choice', 'document.querySelector("[data-switch=requireTap]").disabled && /has not said/.test(document.body.textContent) && !document.querySelector("[data-set=parkAfter]")');
			await t.eval('document.querySelector("[data-switch=requireTap] i").click()');
			await sleep(300);
			if ((await t.eval('window.__posted')).some((m) => m.t === 'req')) throw new Error('a disabled switch asked the host');
		},
	},
	{
		name: 'settings-connection',
		page: 'settings',
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.click('[data-section=connection]');
			await t.posted('Claude’s hook checked on each machine', (m) => m.t === 'req' && m.body.t === 'claude.hook' && m.body.machine === 'studio' && m.body.action === 'check');
			await t.until('missing on studio, with Install', '!!document.querySelector("[data-hook=studio]") && /Not installed/.test(document.body.textContent)');
			await t.until('the host’s version', '/0\\.1\\.0/.test(document.body.textContent)');
			await t.shot('13-shell-settings-connection');
			await t.click('[data-hook=studio]');
			await t.until('asked first', '!!document.querySelector(".gj-sheet [data-ok]")');
			await t.posted('the confirm is a page of its own for Back', (m) => m.t === 'depth' && m.depth === 1);
			await t.click('.gj-sheet [data-ok]');
			await t.posted('install on studio', (m) => m.t === 'req' && m.body.t === 'claude.hook' && m.body.machine === 'studio' && m.body.action === 'install');
			await t.until('installed', '!document.querySelector("[data-hook=studio]") && /Installed\\./.test(document.body.textContent)');
			await t.click('[data-go=pair]');
			await t.posted('the host’s pairing', (m) => m.t === 'go' && m.to === 'pair');
			await t.click('[data-go=watch]');
			await t.posted('the watch’s pairing', (m) => m.t === 'go' && m.to === 'watch');
		},
	},
	{
		// In the Mac app and the Linux app, settings has the middle's place between the panels.
		name: 'settings-desk',
		page: 'settings',
		platform: 'mac',
		// The middle of a window 1440 wide, with both panels beside it.
		size: [780, 800],
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100 }),
		async run(t) {
			await t.until('the cross', '!!document.querySelector(".gj-set-head [data-go=close]")');
			const shown = (q) => `(document.querySelector('${q}')?.getClientRects().length ?? 0) > 0`;
			if (await t.eval(shown('.gj-set-head [data-go=back]'))) throw new Error('an arrow beside the cross, with nowhere to step back to');
			// The choices, then what they change; only what settings lies over.
			const right = `(() => { const c = document.querySelector('.gj-ap-canvas').getBoundingClientRect(), s = document.querySelector('[data-set=appearance]').closest('.gj-set-card').getBoundingClientRect(); return c.left >= s.right && c.right <= innerWidth; })()`;
			if (!(await t.eval(right))) throw new Error('the preview is not to the right of the choices');
			if (await t.eval('!!document.querySelector("[data-section=appearance] .gj-ap-canvas :is(.gj-row, .gj-ap-top)")')) throw new Error('the preview draws rows the app has beside it');
			await t.until('it says that it is a preview', `document.querySelector('.gj-ap-canvas .gj-ap-head b').textContent === 'Preview'`);
			// The reading size is the native view's text, so it is the preview's.
			const type = () => t.eval(`(() => { const s = getComputedStyle(document.querySelector('.gj-ap-prose')); return [parseFloat(s.fontSize), parseFloat(s.lineHeight)]; })()`);
			const sizes = [];
			for (const v of ['s', 'm', 'l']) {
				await t.eval(`document.querySelector('[data-set=readingSize][data-value=${v}]').click()`);
				await t.until(`the reading size ${v}`, `document.documentElement.dataset.read === '${v}'`);
				sizes.push((await type())[0]);
			}
			if (!(sizes[0] < sizes[1] && sizes[1] < sizes[2])) throw new Error(`the preview does not follow the reading size: ${sizes}`);
			await t.eval(`document.querySelector('[data-set=readingSize][data-value=follow]').click()`);
			await t.until('the density’s own', `document.documentElement.dataset.read === undefined`);
			await t.eval('document.querySelector(".gj-set-body").scrollTop = 0');
			await t.shot('13-shell-settings-desk');
			// The section scrolls alone: the head, the list and the preview stay.
			const tops = `JSON.stringify(['.gj-set-head', '.gj-set-nav', '.gj-set-tab', '.gj-ap-canvas'].map((q) => Math.round(document.querySelector(q).getBoundingClientRect().top)))`;
			const before = await t.eval(tops);
			await t.eval('document.querySelector(".gj-set-body").scrollTop = 700');
			await sleep(100);
			if ((await t.eval('document.querySelector(".gj-set-body").scrollTop')) !== 700) throw new Error('the section does not scroll by itself');
			if (await t.eval('document.scrollingElement.scrollHeight > innerHeight')) throw new Error('the page scrolls too');
			if ((await t.eval(tops)) !== before) throw new Error(`moved with the section: ${before} -> ${await t.eval(tops)}`);
			await t.shot('13-shell-settings-desk-scrolled');
			// A choice keeps the place; another section starts at its top.
			await t.eval('document.querySelector("[data-set=shapeAxis][data-value=square]").click()');
			await t.posted('square', (m) => m.t === 'set' && m.name === 'shapeAxis' && m.value === 'square');
			await sleep(200);
			if ((await t.eval('document.querySelector(".gj-set-body").scrollTop')) !== 700) throw new Error('a choice moved the reader');
			await t.click('.gj-set-tab[data-section=notifications]');
			await t.until('at its top', 'document.querySelector(".gj-set-body").scrollTop === 0');
			// The agent rows have theirs in the same place, and it follows what is set.
			await t.click('.gj-set-tab[data-section=rows]');
			const rows = `document.querySelector('.gj-set-sec[data-section=rows] .gj-ap-canvas')`;
			await t.until('the rows’ preview', `/Preview/.test(${rows}.textContent) && ${rows}.querySelectorAll('.gj-row').length === 3 && ${rows}.getBoundingClientRect().left >= document.querySelector('[data-set=ind]').closest('.gj-set-card').getBoundingClientRect().right`);
			await t.click('[data-set=ind][data-value=edge]');
			await t.until('the edge', `${rows}.querySelector('[data-ind=edge]')`);
			await t.shot('13-shell-settings-desk-rows');
			await t.click('.gj-set-tab[data-section=notifications]');
			// The cross closes from however deep.
			await t.click('[data-subpage=notifications]');
			await t.until('the page under it', '/Send when/.test(document.querySelector(".gj-set-body").textContent)');
			await t.click('[data-go=close]');
			await t.posted('closed', (m) => m.t === 'go' && m.to === 'back');
			// Too narrow for the third column: the preview is over the choices, and holds there.
			await t.click('.gj-set-tab[data-section=appearance]');
			await t.size(620, 800);
			await t.until('over them', `document.querySelector('.gj-ap-canvas').getBoundingClientRect().bottom <= document.querySelector('[data-set=appearance]').getBoundingClientRect().top`);
			await t.shot('13-shell-settings-desk-narrow');
			// Narrower than two panes: the arrow steps back to the list, and the cross still closes.
			await t.size(420, 800);
			await t.until('the arrow and the cross', `${shown('.gj-set-head [data-go=back]')} && ${shown('.gj-set-head [data-go=close]')}`);
			await t.click('.gj-set-head [data-go=back]');
			await t.until('the list', shown('.gj-set-tab'));
			if (await t.eval(shown('.gj-set-head [data-go=back]'))) throw new Error('an arrow on the list');
			await t.size(1400, 900);
			await sleep(200);
			await t.shot('13-shell-settings-desk-wide');
		},
	},
	{
		name: 'settings-notifications',
		page: 'settings',
		prefs: () => ({ ...fixture('app.prefs'), resolved: 'natt', theme: 'default', mode: 'dark', scale: 100, notify: true }),
		async run(t) {
			await t.until('the page', '/What is sent/.test(document.body.textContent)');
			await t.until('what is sent, from the app', '/permissions, questions, errors/.test(document.querySelector("[data-subpage=notifications]").textContent)');
			await t.click('[data-subpage=notifications]');
			await t.until('the notifications page, in the page', '/Send when/.test(document.body.textContent) && /Hold back/.test(document.body.textContent)');
			if ((await t.eval('window.__posted')).some((m) => m.t === 'go')) throw new Error('going to the notifications page asked the app');
			if (await t.eval('/Muted spaces/.test(document.body.textContent)')) throw new Error('muted spaces is not built');
			await t.until('the app\'s values: done off, quiet hours on, hide on the lock screen', 'document.querySelector("[data-switch=done]").getAttribute("aria-checked") === "false" && /23:00/.test(document.body.textContent) && document.querySelector("[data-set=lock][data-value=hide]").getAttribute("aria-pressed") === "true"');
			await t.until('battery optimised', '/Optimised/.test(document.body.textContent)');
			await t.shot('13-shell-settings-notifications');
			await t.click('[data-switch=workers]');
			await t.posted('workers on', (m) => m.t === 'set' && m.name === 'workers' && m.value === true);
			await t.click('[data-switch=done]');
			await t.posted('done on', (m) => m.t === 'set' && m.name === 'done' && m.value === true);
			await t.click('[data-set=lock][data-value=all]');
			await t.posted('show all on the lock screen', (m) => m.t === 'set' && m.name === 'lock' && m.value === 'all');
			await t.click('[data-switch=background]');
			await t.posted('background off', (m) => m.t === 'set' && m.name === 'background' && m.value === false);
			await t.click('[data-go=androidNotifications]');
			await t.posted('Android\'s sound settings', (m) => m.t === 'go' && m.to === 'androidNotifications');
			await t.click('[data-go=battery]');
			await t.posted('Android\'s battery settings', (m) => m.t === 'go' && m.to === 'battery');
			await t.click('[data-go=back]');
			await t.until('back on the main page, without asking the app', '/Appearance/.test(document.body.textContent)');
			if ((await t.eval('window.__posted')).some((m) => m.t === 'go' && m.to === 'back')) throw new Error('back from the notifications page left settings');
		},
	},
];

await runCases(CASES, async (t, c) => {
	await t.fake('fake-shell', { world: c.world ? c.world() : fixture('app.world'), prefs: c.prefs ? c.prefs() : fixture('app.prefs') });
	// The app sets it as the document starts; here there may be no element yet.
	if (c.platform) await t.inject(`new MutationObserver((_, o) => { if (document.documentElement) { document.documentElement.dataset.platform = '${c.platform}'; o.disconnect(); } }).observe(document, { childList: true })`);
	if (c.size) await t.size(...c.size);
	await t.open(c.page, 'embed=1&live=1');
	await c.run(t);
});
