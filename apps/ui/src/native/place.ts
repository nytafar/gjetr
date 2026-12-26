// The reader's place when the whole session is drawn again in order (LiveSession.deliver): older turns loaded, or a
// session opened on its tail that is now read whole. The surface puts the first turn it had back once, but the
// Markdown above it grows after that; its own reading position is held until the layout has settled.
import type { ReadingPosition } from '@plugin/native/surface';

/** What this needs of the surface. */
export interface PlacedSurface {
	readingPosition(): ReadingPosition | null;
	restoreReadingPosition(position: ReadingPosition): void;
}

/**
 * Where the reader is, in a turn that is still there: the one they are on, or when it goes (the tail's first turn,
 * cut, comes back whole under another id) the first after it that stays. Null while the view follows the end.
 * [tops] is how far each drawn turn is below the top of the view.
 */
export function placeAmong(at: ReadingPosition | null, drawn: readonly string[], now: readonly string[], tops: () => readonly number[]): ReadingPosition | null {
	if (!at) return null;
	const left = new Set(now);
	if (left.has(at.turnId)) return at;
	const from = drawn.indexOf(at.turnId);
	if (from < 0) return null;
	const i = drawn.findIndex((id, n) => n > from && left.has(id));
	const offset = i < 0 ? undefined : tops()[i];
	return offset === undefined ? null : { turnId: drawn[i]!, offset };
}

/** Notes the reader's place before a whole redraw; what it gives back puts them there after. */
export function keepPlace(surface: PlacedSurface, root: HTMLElement, drawn: readonly string[], now: readonly string[]): () => void {
	const tops = () => {
		const top = root.querySelector('.herdr-native-turns')?.getBoundingClientRect().top ?? 0;
		return [...root.querySelectorAll('.herdr-native-turn')].map((el) => el.getBoundingClientRect().top - top);
	};
	const place = placeAmong(surface.readingPosition(), drawn, now, tops);
	return () => {
		if (place) surface.restoreReadingPosition(place);
	};
}

/**
 * Keeps a view that follows the end at the end when something but the turn being written gets its real height: an
 * image that came, a turn drawn for the first time. The surface goes to the end once, and the scroll that comes of
 * it is told a frame later: when the session has grown in between, that scroll looks like the reader's own hand and
 * the view stops following. WebKitGTK does this each time a session with an image is opened.
 */
export function keepEnd(surface: PlacedSurface, root: HTMLElement): void {
	const turns = root.querySelector<HTMLElement>('.herdr-native-turns');
	if (!turns) return;
	const following = () => surface.readingPosition() === null;
	/** How tall the session was when the view was last seen. */
	let height = turns.scrollHeight;
	const toEnd = () => {
		turns.scrollTop = turns.scrollHeight;
		height = turns.scrollHeight;
	};
	// Before the surface's own listener, which is on the element itself.
	const onScroll = () => {
		const wasAtEnd = turns.scrollTop + turns.clientHeight >= height - 1;
		if (wasAtEnd && turns.scrollHeight > height && following()) toEnd();
		height = turns.scrollHeight;
	};
	root.addEventListener('scroll', onScroll, { capture: true, passive: true });
	const sizes = new ResizeObserver(() => following() && toEnd());
	const watch = (n: Node) => n instanceof HTMLElement && sizes.observe(n);
	turns.childNodes.forEach(watch);
	new MutationObserver((changes) => {
		for (const c of changes) {
			c.addedNodes.forEach(watch);
			c.removedNodes.forEach((n) => n instanceof HTMLElement && sizes.unobserve(n));
		}
	}).observe(turns, { childList: true });
}
