// The terminal's chrome, as a drawing: the terminal itself stays the native libghostty view. What is drawn
// is the one-row key rail and the direction key (design 08), at the two phone widths we care about.
import { AGENTS, FOCUSED } from './fixture.js';
import { icon } from './icons.js';
import { counts, galleryBar, pick, topBar } from './lib.js';
import { cap, note } from './pages.js';

export const TERM_LINES = [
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
	tilde: () => key('~', ' data-char'),
	enter: () => key(icon('corner-down-left', 's'), ' data-enter aria-label="Enter"'),
	kbd: (open) => key(icon('keyboard', 's'), ` aria-label="${open ? 'Hide the keyboard' : 'Show the keyboard'}"${open ? ' data-on' : ''}`),
	sym: (c) => key(c, ' data-char'),
};

// The second row: the characters without a key of their own, as many as the rail has keys.
const RARE = { 11: ['/', '\\', '|', '_', '`', "'", '"', '$', '&amp;', '*', '='], 10: ['/', '-', '\\', '|', '_', '`', '$', '&amp;', '*', '='] };

/**
 * The key rail. `latches`: { ctrl, alt, shift } each '' | 'once' | 'locked'. `dir`: the cross to draw on the
 * direction key, or null. `kb`: the keyboard is up. `cols`: ten or eleven keys (a setting). `sym`: what the
 * symbol key types now. `symRow`: its second row is open (it was held). `symHold`: the key in that row under
 * a held finger, about to become what the symbol key types.
 */
export function rail({ latches = {}, dir = null, kb = false, cols = Number(pick('railKeys', '11')), sym = '/', symRow = false, symHold = '' } = {}) {
	const n = ` data-cols="${cols}" style="--n:${cols}"`;
	const dirKey = `<span class="gj-dirslot">${key(DPAD, ` aria-label="Direction key"${dir ? ' data-held' : ''}`)}${dir ? cross(dir) : ''}</span>`;
	const symKey = key(`${sym}<i class="gj-key-more"></i>`, ` data-char aria-label="${sym}; hold for more"${symRow ? ' data-on' : ''}`);
	const second = symRow ? `<div class="gj-rail" data-flow="second"${n}>${RARE[cols].map((c) => key(c, ` data-char${c === symHold ? ' data-held' : ''}`)).join('')}</div>` : '';
	// Eleven keys put the direction key dead centre and give `-` its own key; ten is the same row without `-`.
	return `${second}<div class="gj-rail"${n}>${K.ctrl(latches.ctrl)}${K.alt(latches.alt)}${K.shift(latches.shift)}${K.esc()}${K.tab()}${dirKey}${symKey}${K.tilde()}${cols === 11 ? K.sym('-') : ''}${K.enter()}${K.kbd(kb)}</div>`;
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
		note('The terminal itself is the native libghostty view; this is only what stands around it. The rail is <b>one row of ten or eleven keys, set to match the keyboard’s columns</b>. Eleven (a Norwegian keyboard, and the default) is Ctrl, Alt, Shift, Esc, Tab, the direction key, /, ~, -, Enter, keyboard, with the direction key dead centre. With ten, <code>-</code> moves to the second row. The row with Shift-Tab and Esc-Esc is gone, and so are the six arrow and page keys.', true) +
		cap('412 wide · keyboard down', 'Shift is set for the next key, Ctrl is locked') +
		device(412, bar + screen(17) + rail({ latches: { ctrl: 'locked', shift: 'once' } })) +
		'<dl class="gj-legend">' +
		`<dt>${legendKey('ctrl', ' data-latchkey')}</dt><dd><b>Latches.</b> Ctrl, Alt and Shift wait for the next key. Quiet until pressed, so the keys that type stand out.</dd>` +
		`<dt>${legendKey('ctrl', ' data-latchkey data-latch="once"')}</dt><dd><b>One tap:</b> holds for the next key, then lets go. Shift, then Tab, is Shift-Tab.</dd>` +
		`<dt>${legendKey('ctrl', ' data-latchkey data-latch="locked"')}</dt><dd><b>Two taps:</b> locked until tapped again.</dd>` +
		`<dt>${legendKey('esc')}</dt><dd>Esc twice is Esc Esc. No key of its own.</dd>` +
		`<dt>${legendKey(icon('corner-down-left', 's'), ' data-enter')}</dt><dd><b>Enter is always here.</b> It sends Enter and leaves the keyboard as it is; with the keyboard down it is the only Enter.</dd>` +
		`<dt>${legendKey('/<i class="gj-key-more"></i>', ' data-char')}</dt><dd><b>The symbol key.</b> A tap types what is on it. A hold opens a second row with the characters that have no key.</dd>` +
		'</dl>' +
		cap('360 wide · keyboard up', 'the keys sit on the keyboard’s own columns') +
		device(360, screen(7) + rail({ kb: true }) + keyboard()) +
		'<h2 class="gal-h">The symbol key and its second row</h2>' +
		note('<b>Hold the symbol key</b> and a second row opens above the rail, with as many characters as the rail has keys. <b>Tap</b> a key there and it types, and the row stays for the next one. <b>Hold</b> a key there and the row closes with that character now on the symbol key, so a tap types it from then on. Holding the symbol key again closes the row.') +
		cap('held: the second row is open', 'taps type; the row stays until it is closed') +
		device(360, screen(4) + rail({ kb: true, symRow: true }) + keyboard()) +
		cap('holding | in the row', 'the row is about to close with | as the new key') +
		device(360, screen(4) + rail({ kb: true, symRow: true, symHold: '|' }) + keyboard()) +
		cap('after', 'one row again; the symbol key types |') +
		device(360, screen(7) + rail({ kb: true, sym: '|' }) + keyboard()) +
		cap('set to ten keys', 'the same row without -; the direction key is one half key right of centre') +
		device(412, screen(7) + rail({ kb: true, cols: 10 }) + keyboard(10)) +
		cap('ten keys, second row open', '- is in the second row') +
		device(360, screen(4) + rail({ kb: true, cols: 10, symRow: true }) + keyboard(10)) +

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

		'<h2 class="gal-h">Key size</h2>' +
		note('A key is as wide as the letter key under it, and <b>it keeps its shape</b>: when it gets narrower it gets shorter too, so the terminal gains the height. Ten keys at 412 is the full size (36 by 44).') +
		cap('ten and eleven keys at 412') +
		device(412, rail({ cols: 10 }), ' data-bare') + device(412, rail({ cols: 11 }), ' data-bare') +
		cap('ten and eleven keys at 360') +
		device(360, rail({ cols: 10 }), ' data-bare') + device(360, rail({ cols: 11 }), ' data-bare');
}
