// The panels, their sheets and the settings from a keyboard (plans/mac-v1.md, section 5): the arrows move the
// focus, Return acts (a button's own), and Escape steps out: of a sheet, of the search, then of the page, which
// is the app's to act on (`go back`). Plain DOM focus, so :focus-visible draws it (axes.css) and a tap does not.

const ROWS = '.gj-row[data-key], .gj-group-head[data-group], .gj-strip-id';
const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])';
/** Which control one is, across a redraw: a row's or a group's own key, else all its data. */
const nameOf = (el) => el.tagName + JSON.stringify(el.dataset.key ?? el.dataset.group ?? { ...el.dataset });

const shown = (el) => el.getClientRects().length > 0;
const typing = (el) => el?.matches?.('input, textarea, select') ?? false;
const plain = (e) => !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing;

/** Focus the app or a key moved here: drawn also when the last thing on the page was a click. */
function focusOn(el) {
	if (!el) return false;
	el.focus({ focusVisible: true, preventScroll: true });
	el.scrollIntoView({ block: 'nearest' });
	return true;
}

/** Redraws [stage] with the focus on the same control after, when it was in there. */
export function keepFocus(stage, redraw) {
	const at = document.activeElement;
	const name = at && at !== stage && stage.contains(at) ? nameOf(at) : null;
	const visible = name !== null && at.matches(':focus-visible');
	redraw();
	if (name === null || at.isConnected) return;
	const same = [...stage.querySelectorAll(at.tagName)].find((el) => nameOf(el) === name && shown(el));
	same?.focus({ focusVisible: visible, preventScroll: true });
}

/** Moves the focus [by] places among the controls of [root], in their order on the page. */
function move(root, selector, by) {
	const all = [...root.querySelectorAll(selector)].filter(shown);
	if (!all.length) return false;
	const at = all.indexOf(document.activeElement);
	return focusOn(all[at < 0 ? (by > 0 ? 0 : all.length - 1) : Math.max(0, Math.min(all.length - 1, at + by))]);
}

/** The focus in the list: where it was, else the row in the middle, else the first one. */
export function focusList(stage) {
	const at = document.activeElement;
	if (at && stage.contains(at) && at.matches(ROWS)) return focusOn(at);
	const pick = [...stage.querySelectorAll('.gj-row[data-selected]'), ...stage.querySelectorAll(ROWS)].find(shown);
	return focusOn(pick);
}

/**
 * The keys of a page. [list]: a panel, whose arrows go through the rows and fold the groups; else every control
 * (the settings). [back]: Escape with nothing of the page's own left to close. [menu]: Shift-Return on a row.
 */
export function pageKeys(stage, { list = false, back, menu, find }) {
	document.addEventListener('keydown', (e) => {
		if (e.defaultPrevented || !plain(e)) return;
		const sheet = document.querySelector('.gj-sheet');
		const at = document.activeElement;
		const take = (done) => {
			if (done !== false) e.preventDefault();
		};
		if (e.key === 'Escape') {
			// Escape in the search is the search's: it closes, and the focus goes to the list.
			if (!sheet && find?.close()) return take(focusList(stage));
			return take(back());
		}
		const by = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
		if (sheet || !list) {
			// A text field's arrows are its own only sideways; a select's are all its own.
			if (by && !at?.matches('select, textarea, input[type=range]')) take(move(sheet ?? stage, FOCUSABLE, by));
			return;
		}
		if (by) return at?.matches('select') ? undefined : take(move(stage, ROWS, by));
		if (typing(at)) return;
		if (e.key === 'Home' || e.key === 'End') return take(move(stage, ROWS, e.key === 'Home' ? -1e6 : 1e6));
		if (e.key === 'Enter' && e.shiftKey && at?.matches('.gj-row[data-key]')) return take(menu?.(at.dataset.key));
		if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
		const head = at?.matches('.gj-group-head');
		const open = head && at.getAttribute('aria-expanded') === 'true';
		if (head && open === (e.key === 'ArrowLeft')) return take(at.click());
		if (head || e.key === 'ArrowRight') return;
		// Left on a row goes to its group's head.
		const all = [...stage.querySelectorAll(ROWS)].filter(shown);
		take(focusOn(all.slice(0, Math.max(0, all.indexOf(at))).reverse().find((x) => x.matches('.gj-group-head'))));
	});
}

/** The first control of a sheet, when the keyboard opened it. */
export const focusIn = (root) => focusOn([...root.querySelectorAll(FOCUSABLE)].find(shown));
