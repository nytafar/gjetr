// Screenshots of every gallery page and variant at a phone viewport (412 × 915), into shots/, in headless
// Chromium. Fails on any console error.
//   node shot.mjs [name-prefix]      (after `node build.mjs`; CHROMIUM=/path to pick the browser)
import { runCases, sleep } from './testing/harness.mjs';

// name, page, query, options: full (the whole page, not one screen), act (a script run before the shot),
// width (a viewport wider than the phone's, for options beside each other)
const SCROLL_TOP = '(() => { const s = [...document.querySelectorAll("#session *")].find(e => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY)); if (s) s.scrollTop = 0; })()';
// Every setting the gallery remembers is named, so a shot never depends on what was last picked.
const DEFAULTS = { theme: 'natt', ind: 'ring', density: 'roomy', lines: 'two', notify: 'on', scale: '100', machine: 'all' };
const q = (over = '') => new URLSearchParams({ ...DEFAULTS, ...Object.fromEntries(new URLSearchParams(over)) }).toString();
// The usage lab's own choices, all of them, so a shot never depends on what was last picked there.
const LAB = 'compare=all&show=both&usageDockLayout=stacked&usageWidgetLayout=auto&widSize=4x3&usageDensity=roomy&usageDetail=auto&meter=bar&usagePic=live&usageWhich=use&dockW=360';
// The usage page's choices, spelled out so a new default does not move a shot.
const USAGE = 'meter=bar&usageDockLayout=stacked&usageWidgetLayout=auto&usageDensity=roomy&usageDetail=auto&usageNote=always';
const lab = (over = '') => q(`${LAB}&${over}`);
const LIST = [
	['01-index', 'index', '', { full: true }],
	['02-tokens-night', 'tokens', 'theme=natt', { full: true }],
	['02-tokens-day', 'tokens', 'theme=dag', { full: true }],
	// The row: ring and roomy are the design; the others are what the settings offer.
	['03-row', 'row', 'ind=ring&density=roomy', { full: true }],
	['03-row-day', 'row', 'ind=ring&density=roomy&theme=dag', { full: true }],
	['03-row-compact', 'row', 'ind=ring&density=tight', { full: true }],
	...['dot', 'edge', 'tag'].map((ind) => [`03-row-setting-${ind}`, 'row', `ind=${ind}&density=roomy`, { full: true }]),
	['04-agents-needs', 'agents', q('preset=needs')],
	['04-agents-needs-day', 'agents', q('preset=needs&theme=dag')],
	['04-agents-space', 'agents', q('preset=space')],
	['04-agents-machine', 'agents', q('preset=machine')],
	['04-agents-recent', 'agents', q('preset=recent')],
	['04-agents-one-machine', 'agents', q('preset=space&machines=1')],
	['04-agents-chip-mac', 'agents', q('preset=needs&machine=mac&open=all')],
	['04-agents-compact', 'agents', q('preset=needs&density=tight&open=all')],
	['04-agents-quiet', 'agents', q('preset=needs&notify=off')],
	// What the frame puts in a panel (#10): the pin, and a call to the Chief of Staff on its spot.
	['04-agents-docked-call', 'agents', q('preset=needs&pin=undock&call=1')],
	['04-agents-pin-dock', 'agents', q('preset=needs&pin=dock&notify=off')],
	['05-workspace', 'workspace', q()],
	['05-workspace-day', 'workspace', q('theme=dag')],
	['05-workspace-one-machine', 'workspace', q('machines=1')],
	['05-workspace-bell-off', 'workspace', q('notify=off&machine=mac')],
	['05-workspace-pin', 'workspace', q('pin=undock')],
	['06-topbar-two', 'topbar', q('lines=two'), { full: true }],
	['06-topbar-two-day', 'topbar', q('lines=two&theme=dag'), { full: true }],
	['06-topbar-one', 'topbar', q('lines=one'), { full: true }],
	['07-native', 'native', q()],
	['07-native-top', 'native', q(), { act: SCROLL_TOP }],
	['07-native-typing', 'native', q(), { act: 'document.querySelector("#session textarea").focus()', type: 'And do the same in the day theme,\nover two lines.' }],
	['07-native-call', 'native', q('call=live'), { act: SCROLL_TOP }],
	['07-native-day', 'native', q('theme=dag'), { act: SCROLL_TOP }],
	['08-terminal', 'terminal', q(), { full: true }],
	['08-terminal-day', 'terminal', q('theme=dag'), { full: true }],
	['09-notifications', 'notifications', q(), { full: true }],
	['09-notifications-day', 'notifications', q('theme=dag'), { full: true }],
	// Two tiers, stacked at a phone's width: the sections, then one section over them (#10).
	['10-settings', 'settings', q(), { full: true }],
	['10-settings-day', 'settings', q('theme=dag'), { full: true }],
	['10-settings-appearance', 'settings', q('section=appearance'), { full: true }],
	['10-settings-views', 'settings', q('section=views'), { full: true }],
	['10-settings-notifications-section', 'settings', q('section=notifications'), { full: true }],
	['10-settings-compact-dot', 'settings', 'theme=natt&ind=dot&density=tight&lines=one&notify=on&scale=115&section=rows', { full: true }],
	['10-settings-column', 'settings', q('layout=column'), { full: true }],
	['10-settings-notifications', 'settings', q('page=notifications&quiet=1'), { full: true }],
	['10-settings-notifications-off', 'settings', q('page=notifications&notify=off'), { full: true }],
	// Usage (design 10): widget, notification line, usage page, session sheet and list badge.
	['14-usage', 'usage', q(USAGE), { full: true }],
	['14-usage-ring', 'usage', q(`${USAGE}&meter=ring`), { full: true }],
	['14-usage-pips', 'usage', q(`${USAGE}&meter=pips`), { full: true }],
	['14-usage-day', 'usage', q(`${USAGE}&theme=dag`), { full: true }],
	['14-usage-tightest', 'usage', q(`${USAGE}&usageDockLayout=tightest&usageWidgetLayout=tightest`), { full: true }],
	['14-usage-side-tight', 'usage', q(`${USAGE}&usageDockLayout=side&usageWidgetLayout=side&usageDensity=tight`), { full: true }],
	['14-usage-note-near', 'usage', q(`${USAGE}&usageNote=near`), { full: true }],
	['14-usage-workspace-line', 'workspace', q('usageDock=line&usageSide=workspace')],
	['14-usage-workspace-open', 'workspace', q('usageDock=open&usageSide=workspace')],
	['14-usage-agents-lines', 'agents', q('preset=needs&usageDock=lines&usageSide=agents')],
	['14-usage-topbar', 'topbar', q('usageBar=context&files=1'), { full: true }],
	['14-usage-settings', 'settings', q('section=usage'), { full: true }],
	// Usage lab: layout options for the open dock and the widget. Every choice is named. The page at a phone's
	// width, then each subject wide, the options beside each other.
	['15-usage-lab', 'usage-lab', lab(), { full: true }],
	['15-usage-lab-dock', 'usage-lab', lab('show=dock&dockW=360'), { full: true, width: 1540 }],
	['15-usage-lab-dock-tight', 'usage-lab', lab('show=dock&dockW=360&usageDensity=tight'), { full: true, width: 1540 }],
	['15-usage-lab-dock-280', 'usage-lab', lab('show=dock&dockW=280'), { full: true, width: 1220 }],
	['15-usage-lab-dock-280-tight', 'usage-lab', lab('show=dock&dockW=280&usageDensity=tight'), { full: true, width: 1220 }],
	['15-usage-lab-dock-460', 'usage-lab', lab('show=dock&dockW=460'), { full: true, width: 1940 }],
	['15-usage-lab-dock-trouble', 'usage-lab', lab('show=dock&usagePic=trouble'), { full: true, width: 1540 }],
	['15-usage-lab-dock-trouble-tight', 'usage-lab', lab('show=dock&usagePic=trouble&usageDensity=tight'), { full: true, width: 1540 }],
	['15-usage-lab-dock-old', 'usage-lab', lab('show=dock&usagePic=old'), { full: true, width: 1540 }],
	['15-usage-lab-dock-all', 'usage-lab', lab('show=dock&usageWhich=all&usageDensity=tight'), { full: true, width: 1540 }],
	['15-usage-lab-dock-full-tight', 'usage-lab', lab('show=dock&usageDensity=tight&usageDetail=full'), { full: true, width: 1540 }],
	['15-usage-lab-dock-sparse', 'usage-lab', lab('show=dock&usageDetail=sparse'), { full: true, width: 1540 }],
	['15-usage-lab-dock-ring', 'usage-lab', lab('show=dock&meter=ring'), { full: true, width: 1540 }],
	['15-usage-lab-dock-ring-tight', 'usage-lab', lab('show=dock&meter=ring&usageDensity=tight'), { full: true, width: 1540 }],
	['15-usage-lab-dock-ring-trouble', 'usage-lab', lab('show=dock&meter=ring&usagePic=trouble'), { full: true, width: 1540 }],
	['15-usage-lab-dock-day', 'usage-lab', lab('show=dock&theme=dag'), { full: true, width: 1540 }],
	['15-usage-lab-widget-4x3', 'usage-lab', lab('show=widget'), { full: true, width: 1240 }],
	['15-usage-lab-widget-4x3-tight', 'usage-lab', lab('show=widget&usageDensity=tight'), { full: true, width: 1240 }],
	['15-usage-lab-widget-2x1', 'usage-lab', lab('show=widget&widSize=2x1'), { full: true, width: 1240 }],
	['15-usage-lab-widget-4x1', 'usage-lab', lab('show=widget&widSize=4x1'), { full: true, width: 1240 }],
	['15-usage-lab-widget-2x2', 'usage-lab', lab('show=widget&widSize=2x2'), { full: true, width: 1240 }],
	['15-usage-lab-widget-4x2', 'usage-lab', lab('show=widget&widSize=4x2'), { full: true, width: 1240 }],
	['15-usage-lab-widget-sizes-ring', 'usage-lab', lab('show=widget&meter=ring&widSize=2x1'), { full: true, width: 1240 }],
	['15-usage-lab-widget-sizes-trouble', 'usage-lab', lab('show=widget&usagePic=trouble&widSize=4x1'), { full: true, width: 1240 }],
	['15-usage-lab-widget-4x4', 'usage-lab', lab('show=widget&widSize=4x4'), { full: true, width: 1240 }],
	['15-usage-lab-widget-4x4-tight', 'usage-lab', lab('show=widget&widSize=4x4&usageDensity=tight'), { full: true, width: 1240 }],
	['15-usage-lab-widget-trouble', 'usage-lab', lab('show=widget&usagePic=trouble'), { full: true, width: 1240 }],
	['15-usage-lab-widget-old', 'usage-lab', lab('show=widget&usagePic=old'), { full: true, width: 1240 }],
	['15-usage-lab-widget-all', 'usage-lab', lab('show=widget&widSize=4x4&usageWhich=all&usageDensity=tight'), { full: true, width: 1240 }],
	['15-usage-lab-widget-pips', 'usage-lab', lab('show=widget&meter=pips'), { full: true, width: 1240 }],
	['15-usage-lab-widget-ring', 'usage-lab', lab('show=widget&meter=ring'), { full: true, width: 1240 }],
	['15-usage-lab-widget-ring-tight', 'usage-lab', lab('show=widget&meter=ring&usageDensity=tight'), { full: true, width: 1240 }],
	['15-usage-lab-widget-ring-4x4', 'usage-lab', lab('show=widget&meter=ring&widSize=4x4'), { full: true, width: 1240 }],
	['15-usage-lab-widget-ring-trouble', 'usage-lab', lab('show=widget&meter=ring&usagePic=trouble'), { full: true, width: 1240 }],
	['15-usage-lab-widget-day', 'usage-lab', lab('show=widget&theme=dag'), { full: true, width: 1240 }],
	['15-usage-lab-widget-home', 'usage-lab', lab('show=widget&compare=one&usageWidgetLayout=side'), { full: true }],
	// As the phone app's hybrid preview loads them (`?embed=1`: no gallery chrome; the app draws the frame).
	['11-app-native', 'native', 'embed=1&theme=natt&rounds=12'],
	['11-app-agents', 'agents', 'embed=1&theme=natt&v=A&preset=needs&open=all'],
];

await runCases(LIST.map(([name, page, query, opts = {}]) => ({ name, page, query, ...opts })), async (t, { name, page, query, act, type, full, width }) => {
	if (width) await t.size(width, 915);
	await t.open(page, query);
	if (act) await t.eval(act);
	if (type) await t.type('#session textarea', type);
	if (act || type) await sleep(300);
	await t.shot(name, { full });
});
