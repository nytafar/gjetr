// The frame's layout policy: given the window and the user's picks, where each side panel goes (docked beside
// the middle or sliding over it), how wide, what the middle keeps, and how settings is laid out. A pure
// function with no DOM, so every frame (the gallery's tablet mock-up, the phone's Compose frame, later the
// desktop) asks the same question and gets the same answer. `fixtures/frame/layout.json` holds the cases
// both sides test against.
//
// The rules, in order:
//   1. Docking needs a window at least `dockFrom` wide; below it (a phone held upright) both panels overlay.
//   2. Each panel docks only if its own switch says so; the two switches are independent.
//   3. A docked panel keeps its width (clamped to minPanel…maxPanel) while the middle keeps minMiddle.
//      If both do not fit, both shrink toward minPanel by the same share; if that is still too much,
//      the panel docked last keeps its place and the other overlays ('no-room').
//   4. The pin in a panel's header undocks a panel shown docked, and docks one shown over the middle, making
//      it the panel docked last so it wins the room. A window that cannot dock offers no pin.
//   5. Settings is two panes (sections beside the section) from `dockFrom` up, else stacked (the sections,
//      then one section over them).

export type Side = 'workspace' | 'agents';

export interface Size {
	/** Width in dp (CSS px on the web). */
	width: number;
	height: number;
}

export interface FramePrefs {
	dock: Record<Side, boolean>;
	/** The width each panel was last given while docked, in dp. */
	width: Record<Side, number>;
	/** The panel docked most recently: it wins when there is room for only one. */
	last: Side;
}

export type OverlayWhy = 'off' | 'narrow' | 'no-room';

export type PanelPlace = { mode: 'docked'; width: number } | { mode: 'overlay'; width: number; why: OverlayWhy };

export interface FrameLayout {
	workspace: PanelPlace;
	agents: PanelPlace;
	/** What the middle keeps, in dp. */
	middle: number;
	/** Whether this window can dock at all (the switches do nothing when it cannot). */
	canDock: boolean;
	settings: 'two-pane' | 'stacked';
}

export const LIMITS = {
	dockFrom: 600,
	minMiddle: 320,
	minPanel: 240,
	maxPanel: 480,
	/** An overlaid panel: at most this wide, and always leaving a touch-wide sliver of the middle. */
	overlayMax: 400,
	overlayGutter: 48,
	/** Where a dragged width settles when it comes near. */
	snaps: [280, 340, 420],
	snapReach: 16,
} as const;

export const DEFAULT_PREFS: FramePrefs = { dock: { workspace: true, agents: true }, width: { workspace: 320, agents: 340 }, last: 'workspace' };

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** A width being dragged: clamped, and pulled onto a snap point when within reach. */
export function dragWidth(width: number): { width: number; snapped: boolean } {
	const w = clamp(Math.round(width), LIMITS.minPanel, LIMITS.maxPanel);
	const snap = LIMITS.snaps.find((p) => Math.abs(p - w) <= LIMITS.snapReach);
	return snap === undefined ? { width: w, snapped: false } : { width: snap, snapped: true };
}

/** The widest a docked panel can be dragged to now, with the other side as it is. */
export function maxDockWidth(window: Size, layout: FrameLayout, side: Side): number {
	const other = side === 'workspace' ? layout.agents : layout.workspace;
	const taken = other.mode === 'docked' ? other.width : 0;
	return clamp(window.width - LIMITS.minMiddle - taken, LIMITS.minPanel, LIMITS.maxPanel);
}

export function frameLayout(window: Size, prefs: FramePrefs): FrameLayout {
	const canDock = window.width >= LIMITS.dockFrom;
	const overlay = (why: OverlayWhy): PanelPlace => ({ mode: 'overlay', width: Math.min(LIMITS.overlayMax, window.width - LIMITS.overlayGutter), why });
	const settings = canDock ? 'two-pane' : 'stacked';
	if (!canDock) return { workspace: overlay('narrow'), agents: overlay('narrow'), middle: window.width, canDock, settings };

	const room = window.width - LIMITS.minMiddle;
	const want = (side: Side) => (prefs.dock[side] ? clamp(prefs.width[side], LIMITS.minPanel, LIMITS.maxPanel) : null);
	let ws = want('workspace');
	let ag = want('agents');
	if (ws !== null && ag !== null && ws + ag > room) {
		// Both shrink by the same share of what each has above the minimum; if even that is too much, the
		// panel docked last is fitted alone and the other overlays.
		const over = ws + ag - room;
		const give = ws + ag - 2 * LIMITS.minPanel;
		if (give >= over) {
			const keep = 1 - over / give;
			ws = Math.floor(LIMITS.minPanel + (ws - LIMITS.minPanel) * keep);
			ag = Math.floor(LIMITS.minPanel + (ag - LIMITS.minPanel) * keep);
		} else if (prefs.last === 'agents') ws = null;
		else ag = null;
	}
	if (ws !== null) ws = Math.min(ws, room - (ag ?? 0));
	if (ag !== null) ag = Math.min(ag, room - (ws ?? 0));
	if (ws !== null && ws < LIMITS.minPanel) ws = null;
	if (ag !== null && ag < LIMITS.minPanel) ag = null;

	const place = (side: Side, w: number | null): PanelPlace => (w !== null ? { mode: 'docked', width: w } : overlay(prefs.dock[side] ? 'no-room' : 'off'));
	const workspace = place('workspace', ws);
	const agents = place('agents', ag);
	const middle = window.width - (ws ?? 0) - (ag ?? 0);
	return { workspace, agents, middle, canDock, settings };
}

/**
 * Where a call's controls sit. A call to an agent's own line sits in that agent's pane (the voice strip over
 * its bar). A call to a Chief of Staff sits where the Chief of Staff lives: its row in the agents panel, when
 * that panel is docked; otherwise it falls back to the pane, as on the phone.
 */
export function callPlace(layout: FrameLayout, line: 'chief' | 'agent'): 'agents-panel' | 'pane' {
	return line === 'chief' && layout.agents.mode === 'docked' ? 'agents-panel' : 'pane';
}

/** What the pin in [side]'s header offers now: to dock it, to undock it, or nothing (the window cannot dock). */
export function pinOffer(layout: FrameLayout, side: Side): 'dock' | 'undock' | null {
	if (!layout.canDock) return null;
	return layout[side].mode === 'docked' ? 'undock' : 'dock';
}

/**
 * The picks after a tap on [side]'s pin. A panel shown docked is undocked; one shown over the middle is docked
 * and becomes the panel docked last, so it wins when there is room for only one (it may already be switched
 * on and overlaid for want of room). Unchanged where the window cannot dock.
 */
export function pin(prefs: FramePrefs, layout: FrameLayout, side: Side): FramePrefs {
	const offer = pinOffer(layout, side);
	if (offer === null) return prefs;
	if (offer === 'undock') return { ...prefs, dock: { ...prefs.dock, [side]: false } };
	return { ...prefs, dock: { ...prefs.dock, [side]: true }, last: side };
}
