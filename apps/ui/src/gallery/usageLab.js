// Usage lab (design 10): layout options for the two surfaces with room, the open dock at the foot of a side
// panel and the home-screen widget at every size it steps through, 2 × 1 to 4 × 4 launcher cells. The layouts are usageLayouts.js's list
// and draw from the one view (the app's UsageView: usageKit); the choices are usagePrefs' (layout, density, detail, meter, accounts),
// so what is flipped here is what Settings → Usage will offer. Only of this page: all options beside each
// other or the chosen one, the picture (live, trouble, no link), the widget's size and the panel's width.
//   ?show=dock|widget   one of the two subjects, for a screenshot
import { icon } from './icons.js';
import { galleryBar, pick } from './lib.js';
import { cap, note } from './pages.js';
import { usageButton, usageScene, usageView } from './usageKit.js';
import { GLANCE_LIMITS, METER_BUILD, WIDGET_SIZES, fitWidgets, layoutsFor, usageDockOpen, usageHome, usageWidget, widgetAuto, widgetHolds, widgetLayout } from './usageLayouts.js';
import { usagePref } from './usagePrefs.js';

const DETAIL = { 1: 'sparse', 2: 'with resets', 3: 'full' };
const SCENES = [['live', 'live'], ['trouble', 'trouble'], ['old', 'no link']];
const SCENE_NOTE = {
	live: 'It is 13:02 and the host was read at 13:01. Three accounts in use: Claude work is at 91 % of its 5h window, Claude private is ahead of pace on the week and has a Fable window, Codex is nearly unused.',
	trouble: 'The same hour, worse: work is at its 5h limit with two agents waiting (blocked), private is past 75 % with its Fable window at 86 %, Codex private needs a login (its figures are from the morning), and the last read of Codex work was rate limited.',
	old: 'No link: the picture read at 13:01, drawn at 18:00. It is dimmed and says so, and every 5h window has reset since, so it shows – and when it reset, never the old figure; the account that was blocked is usable again.',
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
	`<footer class="gj-panel-foot"><button class="gj-cta" data-new-agent aria-label="New agent">${icon('plus', 's')}<span>New agent</span></button>${usageButton(false, usageView())}` +
	`<button class="gj-iconbtn gj-bell" role="switch" aria-checked="true" aria-label="Notifications">${icon('bell')}</button>` +
	`<a class="gj-iconbtn" href="settings.html" aria-label="Settings">${icon('settings')}</a></footer></div>`;

const figure = (l, chosen, inner, spec) =>
	`<figure class="gj-ulab-opt"${chosen ? ' data-chosen' : ''}><figcaption>${l.name}</figcaption>${inner}<p class="gj-ulab-spec">${l.why}</p>${spec}</figure>`;

export function usageLabPage(stage) {
	const density = prefChoice('usageDensity', 'density');
	const detail = prefChoice('usageDetail', 'detail');
	const meterOf = prefChoice('meter', 'meter');
	const which = prefChoice('usageWhich', 'accounts');
	const dockLayout = prefChoice('usageDockLayout', 'dock');
	const widgetChoice = prefChoice('usageWidgetLayout', 'widget');

	const draw = () => {
		const show = pick('show', 'both');
		const all = pick('compare', 'all') === 'all';
		const scene = pick('usagePic', 'live');
		const [cols, rows] = pick('widSize', '4x3').split('x').map(Number);
		const width = Number(pick('dockW', '360'));
		const opts = { density: density.value(), detail: detail.value(), meter: meterOf.value(), link: usageScene(scene).link };
		const view = usageView({ scene, which: which.value() });

		const docks = layoutsFor('dock')
			.filter((l) => all || l.id === dockLayout.value())
			.map((l) => figure(l, all && l.id === dockLayout.value(), panel(usageDockOpen(l.id, view, opts)), ''))
			.join('');
		// At one size: every layout that can be drawn in it. The chosen one is marked (auto: the size's own).
		const chosen = widgetLayout(widgetChoice.value(), cols, rows);
		const held = layoutsFor('widget').filter((l) => widgetHolds(l, cols, rows));
		const widgets = held
			.filter((l) => all || l.id === chosen.id)
			.map((l) => figure(l, all && l.id === chosen.id, usageHome(usageWidget(l.id, view, { ...opts, cols, rows }), cols, rows, !all), `<p class="gj-ulab-spec"><b data-fit></b>${l.build}</p>`))
			.join('');
		const leftOut = layoutsFor('widget').filter((l) => !held.includes(l)).map((l) => l.name.toLowerCase());
		// The same widget at every size, its layout as chosen (auto, or too large for the size: the size picks).
		const sizes = WIDGET_SIZES.map(([c, r]) => {
			const l = widgetLayout(widgetChoice.value(), c, r);
			const own = l.id === widgetAuto(c, r).layout && l.id !== widgetChoice.value();
			return (
				`<figure class="gj-ulab-opt"><figcaption>${c} × ${r} · ${l.name.toLowerCase()}</figcaption>${usageHome(usageWidget(widgetChoice.value(), view, { ...opts, cols: c, rows: r }), c, r, false)}` +
				`<p class="gj-ulab-spec"><b data-fit></b>${own ? `The size’s own layout: ${widgetAuto(c, r).why}.` : ''}</p></figure>`
			);
		}).join('');

		stage.innerHTML =
			note(
				'Layout options for the two places with room: the <b>open dock</b> at the foot of a side panel and the <b>home-screen widget</b>. Every option draws the same view (the app’s <code>UsageView</code>, here from the bridge’s fixtures), so the rules do not move: colour is the level and nothing else (neutral under 75 %, amber from 75, red from 90 and at the limit), times are clock times, a window whose reset has passed shows –. ' +
					'A layout is an <b>organising principle</b>, the same on both surfaces: side by side (accounts down, windows across), stacked (an account at a time), tightest first, or columns (accounts across); minimal is the widget’s for its smallest sizes. <b>Density</b> is spacing and sizes, one block of custom properties per surface and density in ui.css; <b>detail</b> is how much is said (auto, sparse or full); the <b>meter</b> is how a window is drawn (bar, segments or ring), and every layout draws every meter. Each is a line in usagePrefs.',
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
				: '<h2 class="gal-h">The widget, resized</h2>' +
					note('One widget, and the size the user drags it to decides what it shows: there is no small, medium and large to pick between. <b>Proposed</b> steps, in launcher cells of a Galaxy S22+ as measured (One UI’s 4 × 6 grid on 384 × 832 dp: a widget is cols × 90 − 28 by rows × 95 − 34 dp, so 4 × 1 is 331 × 62 and 4 × 3 is 331 × 252; another launcher or grid gives other sizes, and the tablet wants measuring). With the widget’s layout on <b>auto</b> each size gets the layout that suits it; with a layout chosen, that one at every size, showing as much as fits. In the app: Glance’s <code>SizeMode.Responsive</code> with these steps, so the launcher picks the best fit while it is dragged; a meter that fills itself, so no width is worked out; the layout, meter and density as each widget’s own setup, opened by a long press (reconfigurable, and optional when it is placed); the picker’s preview drawn from the real widget on Android 15.') +
					`<div class="gj-ulab-grid" data-subject="widget" style="--opt-w:384px">${sizes}</div>` +
					`<h2 class="gal-h">The widget at ${cols} × ${rows}, every layout</h2>` +
					note(`${cols} × ${rows} cells${leftOut.length ? ` (too small for ${leftOut.join(', ')})` : ''}. The box is that size and no more; with detail on auto each option shows as much as fits, and the line under it says what that came to. Under it too: how Glance would draw it. A tap opens the usage page.`) +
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
			widgetChoice,
			{ name: 'widSize', label: 'widget size', options: WIDGET_SIZES.map(([c, r]) => [`${c}x${r}`, `${c} × ${r}`]), value: () => pick('widSize', '4x3') },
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
