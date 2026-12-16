// Usage lab (design 10): layout options for the two surfaces with room, the open dock at the foot of a side
// panel and the home-screen widget at 4 × 3 and 4 × 4 launcher cells. The layouts are usageLayouts.js's list
// and draw from usageKit's one view; the choices are usagePrefs' (layout, density, detail, meter, accounts),
// so what is flipped here is what Settings → Usage will offer. Only of this page: all options beside each
// other or the chosen one, the picture (live, trouble, no link), the widget's rows and the panel's width.
//   ?show=dock|widget   one of the two subjects, for a screenshot
import { icon } from './icons.js';
import { galleryBar, pick } from './lib.js';
import { cap, note } from './pages.js';
import { usageButton, usageView } from './usageKit.js';
import { GLANCE_LIMITS, METER_BUILD, fitWidgets, layoutsFor, usageDockOpen, usageWidget } from './usageLayouts.js';
import { usagePref } from './usagePrefs.js';

const DETAIL = { 1: 'sparse', 2: 'with resets', 3: 'full' };
const SCENES = [['live', 'live'], ['trouble', 'trouble'], ['old', 'no link']];
const SCENE_NOTE = {
	live: 'It is 14:02 and the host was read at 14:01. Three accounts in use: Claude work is at 91 % of its 5h window, Claude private is ahead of pace on the week and has a Fable window, Codex is nearly unused.',
	trouble: 'Later the same afternoon: work is at its 5h limit with two agents waiting (blocked), private is past 75 % with its Fable window at 86 %, and Codex needs a login, so its figures are from before.',
	old: 'No link: the picture saved at 09:14, drawn at 14:02. It is dimmed and says so, and every 5h window has reset since, so it shows – and when it reset, never the old figure.',
};

/** A usage choice from usagePrefs' list, as a row of the gallery's bar. */
function prefChoice(id, label, only) {
	const p = usagePref(id);
	const options = p.options.filter(([v]) => !only || only.includes(v));
	const value = () => {
		const v = pick(id, p.def);
		return options.some(([o]) => o === v) ? v : options[0][0];
	};
	return { name: id, label, options: options.map(([v, t]) => [v, t.toLowerCase()]), value };
}

/** A side panel's foot drawn alone: a stand-in for the list, the dock, then New agent, the gauge, the bell and Settings. */
const panel = (dock) =>
	`<div class="gj-ulab-panel"><div class="gj-use-fake-list"></div>${dock}` +
	`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent>${icon('plus', 's')}New agent</button>${usageButton(false)}` +
	`<button class="gj-iconbtn gj-bell" role="switch" aria-checked="true" aria-label="Notifications">${icon('bell')}</button>` +
	`<a class="gj-iconbtn" href="settings.html" aria-label="Settings">${icon('settings')}</a></footer></div>`;

/**
 * A stand-in home screen the size of a Galaxy S22+ (384 × 832 dp): four columns of 90 × 110 dp cells, the widget
 * in the first rows, app icons in the rest and the launcher's own dock row last. `whole`: the whole screen; else
 * only the widget and the row under it.
 */
function home(widget, rows, whole) {
	const apps = (n) => Array.from({ length: n }, () => '<i class="gj-ulab-app"></i>').join('');
	return (
		`<div class="gj-home gj-ulab-home"${whole ? ' data-whole' : ''} style="--rows:${rows}">` +
		'<div class="gj-ulab-status"><span>14:02</span><span>5G ▂▄▆ 82 %</span></div>' +
		widget +
		apps(whole ? (6 - rows) * 4 : 4) +
		(whole ? `<div class="gj-ulab-hotseat">${apps(4)}</div>` : '') +
		'</div>'
	);
}

const figure = (l, chosen, inner, spec) =>
	`<figure class="gj-ulab-opt"${chosen ? ' data-chosen' : ''}><figcaption>${l.name}</figcaption>${inner}<p class="gj-ulab-spec">${l.why}</p>${spec}</figure>`;

export function usageLabPage(stage) {
	const density = prefChoice('usageDensity', 'density');
	const detail = prefChoice('usageDetail', 'detail');
	const meterOf = prefChoice('meter', 'meter');
	const which = prefChoice('usageWhich', 'accounts');
	const dockLayout = prefChoice('usageDockLayout', 'dock');
	const widgetLayout = prefChoice('usageWidgetLayout', 'widget');

	const draw = () => {
		const show = pick('show', 'both');
		const all = pick('compare', 'all') === 'all';
		const scene = pick('usagePic', 'live');
		const rows = Number(pick('widRows', '3'));
		const width = Number(pick('dockW', '360'));
		const opts = { density: density.value(), detail: detail.value(), meter: meterOf.value() };
		const view = usageView({ scene, which: which.value() });

		const docks = layoutsFor('dock')
			.filter((l) => all || l.id === dockLayout.value())
			.map((l) => figure(l, all && l.id === dockLayout.value(), panel(usageDockOpen(l.id, view, opts)), ''))
			.join('');
		const widgets = layoutsFor('widget')
			.filter((l) => all || l.id === widgetLayout.value())
			.map((l) => {
				return figure(l, all && l.id === widgetLayout.value(), home(usageWidget(l.id, view, { ...opts, rows }), rows, !all), `<p class="gj-ulab-spec"><b data-fit></b>${l.build}</p>`);
			})
			.join('');

		stage.innerHTML =
			note(
				'Layout options for the two places with room: the <b>open dock</b> at the foot of a side panel and the <b>home-screen widget</b>. Every option draws the same view (usageKit’s <code>usageView</code>), so the rules do not move: colour is the level and nothing else (neutral under 75 %, amber from 75, red from 90 and at the limit), times are clock times, a window whose reset has passed shows –. ' +
					'A layout is an <b>organising principle</b>, the same on both surfaces: a table (accounts × windows), bands (an account at a time), lead (tightest first) or columns (accounts across). <b>Density</b> is spacing and sizes, one block of custom properties per surface and density in ui.css; <b>detail</b> is how much is said (auto, sparse or full); the <b>meter</b> is how a window is drawn (bar, segments or ring), and every layout draws every meter. Each is a line in usagePrefs.',
				true,
			) +
			note(`<b>The picture.</b> ${SCENE_NOTE[scene]}`) +
			(show === 'widget'
				? ''
				: '<h2 class="gal-h">The open dock</h2>' +
					note(`At the foot of a side panel, ${width} px wide here (a panel is 280–460 on a tablet or desktop, about 360 as a phone’s overlay). The head opens the usage page and folds the dock to its one line. With detail on auto, roomy is full and tight is sparse: the numbers, who is running agents, and anything from 75 % up with its reset.`) +
					`<div class="gj-ulab-grid" data-subject="dock" style="--opt-w:${width}px">${docks}</div>`) +
			(show === 'dock'
				? ''
				: '<h2 class="gal-h">The widget</h2>' +
					note(`4 × ${rows} cells of a Galaxy S22+ home screen (384 × 832 dp, cells 90 × 110): ${rows === 3 ? 'half the height above the launcher’s dock row' : 'two thirds of the height above the launcher’s dock row'}. The box is that size and no more; with detail on auto each option shows as much as fits, and the line under it says what that came to. Under it too: how Glance would draw it. A tap opens the usage page.`) +
					`<div class="gj-ulab-grid" data-subject="widget" style="--opt-w:384px">${widgets}</div>` +
					note(`<b>The meter in Glance.</b> ${METER_BUILD[opts.meter]}`) +
					note(`<b>The rest in Glance.</b> ${GLANCE_LIMITS.join(' ')} What fits is measured here in a browser at normal text size: it shows the order things are given up in, not the table the app ships.`));

		// What fitted: the table the app needs, since a widget cannot measure.
		for (const f of fitWidgets(stage)) {
			const at = f.el.closest('.gj-ulab-opt').querySelector('[data-fit]');
			at.textContent = `${f.shown} of ${f.of} accounts · ${DETAIL[f.detail]}${f.tightened ? ' · drawn tight to fit' : ''}. `;
			if (!f.fits) at.dataset.over = '';
		}
	};

	galleryBar(
		'Usage lab · dock and widget layouts',
		[
			{ name: 'compare', label: 'show', options: [['all', 'all options'], ['one', 'the chosen one']], value: () => pick('compare', 'all') },
			dockLayout,
			widgetLayout,
			{ name: 'widRows', label: 'widget size', options: [['3', '4 × 3'], ['4', '4 × 4']], value: () => pick('widRows', '3') },
			density,
			detail,
			meterOf,
			{ name: 'usagePic', label: 'picture', options: SCENES, value: () => pick('usagePic', 'live') },
			which,
			{ name: 'dockW', label: 'panel width', options: [['280', '280'], ['320', '320'], ['360', '360'], ['460', '460']], value: () => pick('dockW', '360') },
		],
		draw,
	);
	draw();
}
