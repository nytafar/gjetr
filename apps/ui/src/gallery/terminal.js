// The terminal's chrome, as a drawing: the terminal itself stays the native libghostty view. What is drawn
// is the one-row key rail and the direction key (design 08), at the two phone widths we care about.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { counts, galleryBar, pick, topBar } from './lib.js';
import { cap, note } from './pages.js';

const TERM_LINES = [
	'<span class="t-dim">&gt;</span> Draw the key rail on one row',
	'',
	'<span class="t-dim">●</span> I will start with the latches, since every other',
	'  key depends on them.',
	'',
	'<span class="t-dim">●</span> <span class="t-green">Write</span>(apps/ui/src/gallery/terminal.js)',
	'  <span class="t-dim">⎿  Wrote 214 lines</span>',
	'',
	'<span class="t-dim">●</span> <span class="t-green">Bash</span>(node build.mjs &amp;&amp; node shot.mjs)',
	'  <span class="t-dim">⎿  wrote shots/08-terminal.png</span>',
	'',
	'<span class="t-blue">✻</span> Looking at the shots… <span class="t-dim">(1m 12s · ↑ 3.1k tokens)</span>',
	'',
	'<span class="t-dim">────────────────────────────────────────────────────</span>',
	'<span class="t-dim">&gt;</span> and keep Enter on the rail<span class="t-cursor"> </span>',
	'<span class="t-dim">────────────────────────────────────────────────────</span>',
	'  <span class="t-dim">⏵⏵ accept edits on (shift+tab to cycle)</span>',
];
/** The terminal's last `rows` lines: with the keyboard up it is shorter, and it is never drawn over. */
const screen = (rows) => `<pre class="gj-term" style="height:${rows * 15.4 + 16}px">${TERM_LINES.slice(-rows).join('\n')}</pre>`;

// The direction key's own glyph: a dot with four heads, so it reads as "all directions" and not as "move".
const DPAD =
	'<svg class="gj-ico gj-dpad" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.6"/><path d="M12 2.8l3.4 4.2H8.6zM12 21.2l-3.4-4.2h6.8zM2.8 12l4.2-3.4v6.8zM21.2 12l-4.2 3.4V8.6z"/></svg>';

/**
 * The compact cross (design 08): three rows, the key in the middle.
 *   PgUp   ↑   Home
 *    ⇤  ←  ●  →  ⇥
 *   PgDn   ↓   End
 * `active`: the key under the finger. `mode`: 'pinned' (tapped open, the middle closes) or 'drag' (held).
 */
function cross({ mode, place, active = '', thumb = '' }) {
	const word = (id, text, col) => `<button class="gj-dir-key" data-k="${id}" data-word style="grid-column:${col}"${active === id ? ' data-active' : ''}>${text}</button>`;
	const arrow = (id, ico, label) => `<button class="gj-dir-key" data-k="${id}" aria-label="${label}"${active === id ? ' data-active' : ''}>${icon(ico, 's')}</button>`;
	return (
		`<div class="gj-dir" data-mode="${mode}" data-place="${place}" role="group" aria-label="Direction keys">` +
		word('pgup', 'PgUp', '1 / 3') + arrow('up', 'arrow-up', 'Up') + word('home', 'Home', '4 / 6') +
		arrow('bol', 'arrow-left-to-line', 'Start of line') + arrow('left', 'arrow-left', 'Left') +
		`<button class="gj-dir-key" data-k="mid" aria-label="${mode === 'pinned' ? 'Close' : 'Direction key'}">${mode === 'pinned' ? icon('x', 's') : DPAD}</button>` +
		arrow('right', 'arrow-right', 'Right') + arrow('eol', 'arrow-right-to-line', 'End of line') +
		word('pgdn', 'PgDn', '1 / 3') + arrow('down', 'arrow-down', 'Down') + word('end', 'End', '4 / 6') +
		(thumb ? `<i class="gj-thumb" data-at="${thumb}"></i>` : '') +
		'</div>'
	);
}

const key = (inner, attrs = '') => `<button class="gj-key"${attrs}>${inner}</button>`;
const latch = (name, inner, state) => key(inner, ` data-latchkey aria-label="${name}"${state ? ` data-latch="${state}" aria-pressed="true"` : ''}`);
const K = {
	ctrl: (s) => latch('Ctrl', 'ctrl', s),
	alt: (s) => latch('Alt', 'alt', s),
	shift: (s) => latch('Shift', icon('arrow-big-up', 's'), s),
	esc: () => key('esc'),
	tab: () => key('tab'),
	slash: (open) => key('/<i class="gj-key-more"></i>', ` data-char aria-label="Slash; hold for more"${open ? ' data-held' : ''}`),
	tilde: () => key('~', ' data-char'),
	enter: () => key(icon('corner-down-left', 's'), ' data-enter aria-label="Enter"'),
	kbd: (open) => key(icon('keyboard', 's'), ` aria-label="${open ? 'Hide the keyboard' : 'Show the keyboard'}"${open ? ' data-on' : ''}`),
	more: (open) => key(icon('ellipsis', 's'), ` aria-label="More keys"${open ? ' data-on' : ''}`),
	sym: (c) => key(c, ' data-char'),
};

/**
 * The key rail. `latches`: { ctrl, alt, shift } each '' | 'once' | 'locked'. `dir`: the cross to draw on the
 * direction key, or null. `kb`: the keyboard is up. `flow`: 'fit' (the design), 'scroll' or 'rows' (the two
 * ways out that were weighed). `hold`: the slash key is held and shows what else it types.
 */
function rail({ latches = {}, dir = null, kb = false, flow = 'fit', second = false, hold = false, cols = Number(pick('railKeys', '11')) } = {}) {
	const dirKey = `<span class="gj-dirslot">${key(DPAD, ` aria-label="Direction key"${dir ? ' data-held' : ''}`)}${dir ? cross(dir) : ''}</span>`;
	const slash = `<span class="gj-dirslot">${K.slash(hold)}${hold ? `<span class="gj-pop" role="group" aria-label="More characters">${cols === 10 ? '<b>-</b>' : ''}<b>_</b><b>\\</b><b>|</b></span>` : ''}</span>`;
	const lead = K.ctrl(latches.ctrl) + K.alt(latches.alt) + K.shift(latches.shift) + K.esc() + K.tab() + dirKey;
	if (flow === 'scroll') {
		return `<div class="gj-rail" data-flow="scroll"><div class="gj-rail-scroll">${lead}${K.slash()}${K.tilde()}${K.sym('-')}</div><div class="gj-rail-pin">${K.enter()}${K.kbd(kb)}</div></div>`;
	}
	if (flow === 'rows') {
		return (
			(second ? `<div class="gj-rail" data-flow="second">${['/', '~', '-', '_', '\\', '|', '`', '$', '&amp;'].map(K.sym).join('')}</div>` : '') +
			`<div class="gj-rail">${lead}${K.more(second)}${K.enter()}${K.kbd(kb)}</div>`
		);
	}
	// Eleven keys put the direction key dead centre and give `-` its own key; ten is the same row without `-`.
	return `<div class="gj-rail" data-cols="${cols}">${lead}${slash}${K.tilde()}${cols === 11 ? K.sym('-') : ''}${K.enter()}${K.kbd(kb)}</div>`;
}

/** The system keyboard, drawn only so the rail and the cross can be seen against it. */
function keyboard(cols = Number(pick('railKeys', '11'))) {
	const r = (keys, cls = '') => `<div class="gj-kb-row${cls}">${keys.map((k) => `<i${k.length > 1 ? ` data-wide="${k}"` : ''}>${k.length > 1 ? '' : k}</i>`).join('')}</div>`;
	return `<div class="gj-kb" aria-hidden="true">${r([...(cols === 11 ? 'qwertyuiopå' : 'qwertyuiop')])}${cols === 11 ? r([...'asdfghjkløæ']) : r([...'asdfghjkl'], ' gj-kb-in')}${r(['shift', ...'zxcvbnm', 'back'])}${r(['sym', ',', 'space', '.', 'enter'])}</div>`;
}

const device = (w, inner, attrs = '') => `<div class="gj-frame" data-w="${w}"${attrs}>${inner}</div>`;

export function terminalPage(stage) {
	galleryBar('Terminal chrome', []);
	const bar = topBar({ agent: FOCUSED, view: 'terminal', waiting: counts(AGENTS) });
	const legendKey = (inner, attrs = '') => `<span class="gj-key" style="width:40px;height:32px"${attrs}>${inner}</span>`;
	stage.innerHTML =
		note('The terminal itself is the native libghostty view; this is only what stands around it. The rail is <b>one row of ten or eleven keys, set to match the keyboard’s columns</b>. Eleven (a Norwegian keyboard, and the default) is Ctrl, Alt, Shift, Esc, Tab, the direction key, /, ~, -, Enter, keyboard, with the direction key dead centre. With ten, <code>-</code> moves under a hold on <code>/</code>. The row with Shift-Tab and Esc-Esc is gone, and so are the six arrow and page keys.', true) +
		cap('412 wide · keyboard down', 'Shift is set for the next key, Ctrl is locked') +
		device(412, bar + screen(17) + rail({ latches: { ctrl: 'locked', shift: 'once' } })) +
		'<dl class="gj-legend">' +
		`<dt>${legendKey('ctrl', ' data-latchkey')}</dt><dd><b>Latches.</b> Ctrl, Alt and Shift wait for the next key. Quiet until pressed, so the keys that type stand out.</dd>` +
		`<dt>${legendKey('ctrl', ' data-latchkey data-latch="once"')}</dt><dd><b>One tap:</b> holds for the next key, then lets go. Shift, then Tab, is Shift-Tab.</dd>` +
		`<dt>${legendKey('ctrl', ' data-latchkey data-latch="locked"')}</dt><dd><b>Two taps:</b> locked until tapped again.</dd>` +
		`<dt>${legendKey('esc')}</dt><dd>Esc twice is Esc Esc. No key of its own.</dd>` +
		`<dt>${legendKey(icon('corner-down-left', 's'), ' data-enter')}</dt><dd><b>Enter is always here.</b> It sends Enter and leaves the keyboard as it is; with the keyboard down it is the only Enter.</dd>` +
		`<dt>${legendKey('/<i class="gj-key-more"></i>', ' data-char')}</dt><dd>Hold for <code>_</code> <code>\\</code> <code>|</code> (and <code>-</code> on a ten-key rail): slide to one and let go.</dd>` +
		'</dl>' +
		cap('360 wide · keyboard up', 'the keys sit on the keyboard’s own columns') +
		device(360, screen(7) + rail({ kb: true }) + keyboard()) +
		cap('holding /', 'the characters that lost their key') +
		device(360, screen(4) + rail({ kb: true, hold: true }) + keyboard()) +

		cap('set to ten keys', 'the same row without -; the direction key is one half key right of centre') +
		device(412, screen(7) + rail({ kb: true, cols: 10 }) + keyboard(10)) +
		cap('holding / on the ten-key rail') +
		device(360, screen(4) + rail({ kb: true, hold: true, cols: 10 }) + keyboard(10)) +

		'<h2 class="gal-h">The direction key</h2>' +
		note('One key for the cursor and the conversation. <b>Tap</b> and the cross opens and stays: every key in it is a plain key, a hold repeats, and the middle closes it. <b>Hold and drag</b> shows the same cross while the finger is down: a key is sent as the finger enters it, repeats while it stays, and letting go closes. PgUp, PgDn, Home and End go to the program like any key.') +
		cap('tapped open · keyboard up', 'around the key: the middle is the key itself') +
		device(412, screen(7) + rail({ kb: true, dir: { mode: 'pinned', place: 'around' } }) + keyboard()) +
		cap('tapped open · keyboard down', 'no room below the rail, so the cross stands on it') +
		device(412, screen(13) + rail({ dir: { mode: 'pinned', place: 'above' } })) +
		cap('held and dragged · keyboard up', 'the finger is on ←, which repeats until it moves or lifts') +
		device(412, screen(7) + rail({ kb: true, dir: { mode: 'drag', place: 'around', active: 'left', thumb: 'left' } }) + keyboard()) +
		cap('held and dragged · keyboard down', 'the cross is lifted clear of the thumb; it follows how far the finger has moved') +
		device(412, screen(13) + rail({ dir: { mode: 'drag', place: 'above', active: 'pgup', thumb: 'off-pgup' } })) +
		cap('360 wide', 'the cross keeps its size and still clears both edges') +
		device(360, screen(7) + rail({ kb: true, dir: { mode: 'pinned', place: 'around' } }) + keyboard()) +
		note('With the keyboard down the finger never has to travel over the keys it wants: it moves from where it landed, and the cross above shows where that is. A drag one key-width to the left is ←, two is the start of the line; up and to the left is PgUp. With the keyboard up the finger is on the keys themselves.') +

		'<h2 class="gal-h">When the keys do not fit</h2>' +
		note('<b>They fit.</b> A key is as wide as the letter key under it: with eleven, about 33 at 412 and 28 at 360; with ten, 36 and 31. So the design is one fixed row that follows the keyboard’s column count. The two ways out were drawn to be weighed:') +
		cap('A · fixed row, hold / for more', 'the design') +
		device(412, rail(), ' data-bare') + device(360, rail(), ' data-bare') +
		cap('B · the row scrolls', '44-wide keys, Enter and the keyboard key pinned') +
		device(412, rail({ flow: 'scroll' }), ' data-bare') + device(360, rail({ flow: 'scroll' }), ' data-bare') +
		cap('C · a second row behind ⋯', 'closed, and open') +
		device(412, rail({ flow: 'rows' }), ' data-bare') + device(360, rail({ flow: 'rows', second: true }), ' data-bare') +
		'<dl class="gj-legend">' +
		'<dt><b>A</b></dt><dd>Every key always in the same place, nothing hidden but a few rare characters. Narrow keys at 360, but no narrower than the keyboard below.</dd>' +
		'<dt><b>B</b></dt><dd>Wide keys, but a key is not where it was, a sideways drag on the rail is both "scroll" and "direction key", and <code>/</code> and <code>~</code> start off-screen.</dd>' +
		'<dt><b>C</b></dt><dd>Room for every symbol, at the cost of a key for ⋯ and a tap before <code>/</code>. The second row takes 50 px from the terminal while it is open.</dd>' +
		'</dl>' +
		note('Recommended: <b>A</b>, and <b>C</b> only as the fallback when a key would be narrower than the keyboard’s own (a split screen). How many keys the row shows is a setting (Settings → Views → Keys on the rail).');
}
