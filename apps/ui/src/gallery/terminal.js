// The terminal's chrome, as a drawing: the terminal itself stays the native libghostty view. What is
// drawn is the one-row key rail and the direction key.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { counts, galleryBar, topBar } from './lib.js';

const cap = (title, note = '') => `<div class="gal-cap"><b>${title}</b>${note ? ` · ${note}` : ''}</div>`;

const TERM_SCREEN =
	'<span class="t-dim">╭────────────────────────────────────────────────╮</span>\n' +
	'<span class="t-dim">│</span> <span class="t-amber">✻</span> Claude Code   <span class="t-dim">~/code/gjetr-live · round-1</span>    <span class="t-dim">│</span>\n' +
	'<span class="t-dim">╰────────────────────────────────────────────────╯</span>\n\n' +
	'<span class="t-dim">&gt;</span> Tegn agentlista i tre varianter\n\n' +
	'<span class="t-dim">●</span> Jeg begynner med raden, siden alle tre listene\n  bruker den.\n\n' +
	'<span class="t-dim">●</span> <span class="t-green">Write</span>(apps/ui/src/gallery/lists.js)\n  <span class="t-dim">⎿  Wrote 214 lines</span>\n\n' +
	'<span class="t-dim">●</span> <span class="t-green">Bash</span>(node build.mjs &amp;&amp; node shot.mjs)\n  <span class="t-dim">⎿  wrote shots/03-agents-A.png</span>\n\n' +
	'<span class="t-blue">✻</span> Ser over skjermbildene… <span class="t-dim">(1m 12s · ↑ 3.1k tokens)</span>\n\n' +
	'<span class="t-dim">──────────────────────────────────────────────────</span>\n' +
	'<span class="t-dim">&gt;</span> og gjør toppfeltet til én linje<span class="t-cursor"> </span>\n' +
	'<span class="t-dim">──────────────────────────────────────────────────</span>\n' +
	'  <span class="t-dim">⏵⏵ godta endringer (shift+tab bytter)</span>';

/**
 * The direction key, held and dragged: zones as cells on a 7 × 9 grid, the key at (4, 5). Every cell is a
 * key sent to the terminal; nothing scrolls the view on its own.
 */
const DRAG_CELLS = [
	[4, 1, 'far', 'arrow-up-to-line', 'Home'],
	[4, 2, 'page', 'chevrons-up', 'PgUp'],
	[4, 3, 'hold', 'repeat', 'hold ↑'],
	[4, 4, 'tap', 'arrow-up', ''],
	[1, 5, 'jump', 'arrow-left-to-line', 'linje-start'],
	[2, 5, 'hold', 'repeat', 'hold ←'],
	[3, 5, 'tap', 'arrow-left', ''],
	[4, 5, 'key', 'move', ''],
	[5, 5, 'tap', 'arrow-right', ''],
	[6, 5, 'hold', 'repeat', 'hold →'],
	[7, 5, 'jump', 'arrow-right-to-line', 'linje-slutt'],
	[4, 6, 'tap', 'arrow-down', ''],
	[4, 7, 'hold', 'repeat', 'hold ↓'],
	[4, 8, 'page', 'chevrons-down', 'PgDn'],
	[4, 9, 'far', 'arrow-down-to-line', 'End'],
];

/** Tapped open and left open: the same keys as plain buttons on a 5 × 7 grid (hold one to repeat it). */
const PINNED_CELLS = [
	[3, 1, 'far', null, 'Home'],
	[3, 2, 'page', null, 'PgUp'],
	[3, 3, 'tap', 'arrow-up', ''],
	[1, 4, 'jump', 'arrow-left-to-line', ''],
	[2, 4, 'tap', 'arrow-left', ''],
	[3, 4, 'key', 'x', ''],
	[4, 4, 'tap', 'arrow-right', ''],
	[5, 4, 'jump', 'arrow-right-to-line', ''],
	[3, 5, 'tap', 'arrow-down', ''],
	[3, 6, 'page', null, 'PgDn'],
	[3, 7, 'far', null, 'End'],
];

/** `mode`: 'zones' (the labelled drawing), 'drag' (over the terminal while held) or 'pinned' (tapped open). */
function dirPad(mode, active) {
	const cells = mode === 'pinned' ? PINNED_CELLS : DRAG_CELLS;
	const small = mode === 'drag';
	return (
		`<div class="gj-dir" data-mode="${mode}">` +
		cells
			.map(([c, r, zone, ico, label]) => {
				// A key with a name (PgUp, Home) is its name where there is room, and an icon in the small drag view.
				const named = zone === 'page' || zone === 'far';
				const inner =
					named && !small
						? `<span class="gj-dir-word">${label}</span>`
						: icon(ico, small ? 'xs' : 's') + (label && mode === 'zones' ? `<span class="gj-dir-label">${label}</span>` : '');
				return `<span class="gj-dir-cell" data-zone="${zone}" style="grid-column:${c};grid-row:${r}"${active === `${c},${r}` ? ' data-active' : ''}>${inner}</span>`;
			})
			.join('') +
		'</div>'
	);
}

/** The key rail, one row. `dir`: the direction key is lit (held, or its keys stand open). */
function rail({ dir = false, shift = false } = {}) {
	const key = (inner, attrs = '') => `<button class="gj-key"${attrs}>${inner}</button>`;
	return (
		'<div class="gj-rail">' +
		key('Esc') +
		key('Tab') +
		key('⇧', ` aria-label="Shift"${shift ? ' data-latch="once"' : ''}`) +
		key('Ctrl') +
		key('Alt') +
		key(icon('move'), ` aria-label="Piltast"${dir ? ' data-held' : ''}`) +
		key('/<span class="gj-key-hint">…</span>') +
		key(icon('keyboard'), ' aria-label="Tastatur"') +
		'</div>'
	);
}

export function terminalPage(stage) {
	galleryBar('Terminal (illustrasjon)', []);
	const bar = topBar({ agent: FOCUSED, variant: 'one', view: 'terminal', waiting: counts(AGENTS) });
	const legendKey = (text) => `<span class="gj-key" style="width:44px;height:30px">${text}</span>`;
	const legendCell = (zone, inner) => `<span class="gj-dir-cell" data-zone="${zone}">${inner}</span>`;
	const word = (t) => `<span class="gj-dir-word">${t}</span>`;
	const screen = (overlay = '') => `<pre class="gj-term" style="height:400px">${TERM_SCREEN}${overlay}</pre>`;
	stage.innerHTML =
		'<p class="gal-note" style="padding-top:16px">Terminalen selv er den native libghostty-visningen; dette er bare rammen rundt den. Skinna har én rad: raden med ⇧Tab og Esc Esc er borte.</p>' +
		cap('terminal med tastaturskinne', '⇧ er satt for neste tast') +
		`<div class="gj-frame">${bar}${screen()}${rail({ shift: true })}</div>` +
		`<dl class="gj-legend"><dt>${legendKey('⇧')}</dt><dd>⇧, Ctrl og Alt er låser: ett trykk gjelder neste tast, to trykk låser. ⇧ og så Tab gir ⇧Tab.</dd><dt>${legendKey('Esc')}</dt><dd>To trykk er Esc Esc. Ingen egen tast.</dd><dt>${legendKey('/')}</dt><dd>Hold for - | ~ \\ og andre tegn.</dd></dl>` +
		cap('piltasten trykket: tastene står åpne', 'vanlige knapper · hold én for å gjenta · midten eller piltasten lukker') +
		`<div class="gj-frame">${bar}${screen(dirPad('pinned', null))}${rail({ dir: true })}</div>` +
		cap('piltasten holdt og dratt', 'tommelen står på «hold ←» · slipp for å lukke') +
		`<div class="gj-frame">${bar}${screen(dirPad('drag', '2,5'))}${rail({ dir: true })}</div>` +
		'<p class="gal-note">Skinna ligger nederst på skjermen, så tastene nedover har ingen plass under fingeren, og tommelen dekker det den peker på. Tegningen løfter derfor tastene opp over skinna. Alternativet er å tegne dem rundt selve tasten, slik det er beskrevet, og la retningen nedover gå over tastaturet uten å synes.</p>' +
		cap('sonene når tasten holdes og dras', 'fra tasten og utover') +
		`<div class="gj-frame" style="padding:16px 0">${dirPad('zones', null)}</div>` +
		'<dl class="gj-legend">' +
		`<dt>${legendCell('tap', icon('arrow-up', 'xs'))}</dt><dd><b>Nærmest:</b> ett tastetrykk på pila.</dd>` +
		`<dt>${legendCell('hold', icon('repeat', 'xs'))}</dt><dd><b>Lenger ut:</b> pila holdes og gjentas til du slipper eller drar tilbake.</dd>` +
		`<dt>${legendCell('jump', icon('arrow-left-to-line', 'xs'))}</dt><dd><b>Helt til venstre og høyre:</b> starten og slutten av linja.</dd>` +
		`<dt>${legendCell('page', word('Pg'))}</dt><dd><b>Lenger opp og ned:</b> Page Up og Page Down, sendt til terminalen som vanlige taster. De ruller samtalen i programmet.</dd>` +
		`<dt>${legendCell('far', word('Hm'))}</dt><dd><b>Ytterst:</b> Home og End, også sendt til terminalen.</dd>` +
		'</dl>';
}
