// Screenshots of the tablet mock-up (tablet.html, design round 3) at the tablet's size, 1000 × 600 landscape
// and 600 × 1000 portrait, into shots/13-tablet-*.png. Needs a build first (node build.mjs).
//   node tablet-shot.mjs [name-prefix]
import { runCases, sleep } from './testing/harness.mjs';

const D = { device: 'tablet', dockWs: '1', dockAg: '1', wWs: '320', wAg: '340', center: 'native', call: 'none', settings: 'closed', later: 'none', second: 'agent', ws: '0.5', theme: 'natt', ui: 'closed', usage: 'off' };
// Every choice is named, so a shot never depends on what was last picked; the shot's own query wins.
const q = (over) => new URLSearchParams({ ...D, ...Object.fromEntries(new URLSearchParams(over)) }).toString();
const PHONE_LAND = { width: 832, height: 384 };
const PHONE_PORT = { width: 384, height: 832 };
// name, query, a script run before the shot, the window
const LIST = [
	// Decided (#10): docking each panel on its own, resizing, the two calls, two-tier settings.
	['dock-both', ''],
	// Usage (design 10): at the foot of a docked panel, or in the top bar.
	['usage-foot-line', 'usage=line'],
	['usage-foot-open', 'usage=open'],
	['usage-agents-foot', 'usage=agents'],
	['usage-top', 'usage=top'],
	['dock-left', 'dockAg=0'],
	['dock-right', 'dockWs=0'],
	['dock-none', 'dockWs=0&dockAg=0'],
	['dock-none-open', 'dockWs=0&dockAg=0', 'document.querySelector(".tb-grip[data-side=agents]").click()'],
	['dock-both-terminal', 'center=terminal'],
	['dock-both-wide', 'wWs=460&wAg=420'],
	['call-agent', 'call=agent'],
	['call-chief', 'call=chief'],
	['call-chief-no-dock', 'call=chief&dockAg=0'],
	['settings', 'settings=open'],
	['settings-section', 'settings=open', 'document.querySelector(".tb-set-if").contentDocument.querySelectorAll("[data-section]")[3].click()'],
	['pin-agents', 'dockAg=0', 'document.querySelector(".tb-grip[data-side=agents]").click()'],
	['day', 'theme=dag&call=chief'],
	['switcher', 'ui=open'],
	['phone-land-both', 'device=phone-land', '', PHONE_LAND],
	['phone-land-left', 'device=phone-land&dockAg=0', '', PHONE_LAND],
	['phone-land-chief', 'device=phone-land&call=chief', '', PHONE_LAND],
	['phone-land-settings', 'device=phone-land&settings=open', '', PHONE_LAND],
	['phone-port', 'device=phone-port', '', PHONE_PORT],
	['phone-port-settings', 'device=phone-port&settings=open', '', PHONE_PORT],
	['phone-port-settings-section', 'device=phone-port&settings=open', 'document.querySelector(".tb-set-if").contentDocument.querySelectorAll("[data-section]")[1].click()', PHONE_PORT],
	['tablet-portrait', '', '', { width: 600, height: 1000 }],
	['tablet-portrait-agents-last', 'last=agents', '', { width: 600, height: 1000 }],
	['tablet-portrait-chief', 'last=agents&call=chief', '', { width: 600, height: 1000 }],
	// Alternatives not chosen, kept in the mock.
	['alt-call-full', 'call=full'],
	['alt-call-left-dock', 'call=dock'],
	['alt-settings-column', 'settings=column'],
	['alt-settings-narrow', 'settings=narrow'],
	['alt-settings-sheet', 'settings=sheet'],
	// Later: kept for the next round.
	['later-rails', 'later=rails'],
	['later-tabs', 'later=tabs'],
	['later-split', 'later=split'],
	['later-split-chief-call', 'later=split&call=chief'],
	['later-split-same', 'later=split&second=term'],
];

await runCases(LIST.map(([name, query, act, size]) => ({ name, query, act, size })), async (t, { name, query, act, size }) => {
	if (size) await t.size(size.width, size.height);
	await t.open('tablet', q(query));
	await sleep(600);
	if (act) {
		await t.eval(act);
		await sleep(900);
	}
	await t.shot(`13-tablet-${name}`);
}, { width: 1000, height: 600 });
