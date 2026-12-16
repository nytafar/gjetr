// Usage (design 10): every choice about where usage shows, how it looks and how much room it takes, as one
// list. The settings page draws itself from this list and every surface reads the same values, so a new
// option is one line here and one branch where it is drawn. Two groups: what (logical choices: what is shown
// and where) and look (visual settings: how it is drawn, never what is said). The ids are the gallery's remembered choices (lib.js KEEP), and later the app's prefs.

import { layoutsFor } from './usageLayouts.js';

const layouts = (surface) => layoutsFor(surface).map((l) => [l.id, l.name]);

export const USAGE_GROUPS = [
	['what', 'What and where', 'Logical choices: what is shown, and in which place. They change what you learn.'],
	['look', 'Look', 'Visual settings: how it is drawn. They never change what is said.'],
];

export const USAGE_PREFS = [
	{ id: 'usageSide', group: 'what', title: 'Panel', sub: 'The dock sits at the foot of this side panel', options: [['workspace', 'Workspace'], ['agents', 'Agents']], def: 'workspace' },
	{ id: 'usageDock', group: 'what', title: 'Dock', sub: 'Off: the gauge at the foot of the workspace panel becomes a meter of the tightest window', options: [['off', 'Off'], ['line', 'One line'], ['lines', 'Per account'], ['open', 'Open']], def: 'line' },
	{ id: 'usageNote', group: 'what', title: 'Permanent notification', sub: 'A bar per account in its folded line, an account per line when opened. Near a limit: only while a window is at 75 % or more', options: [['off', 'Off'], ['always', 'Always'], ['near', 'Near a limit']], def: 'always' },
	{ id: 'usageBar', group: 'what', title: 'Top bar', sub: 'Held back: a phone’s bar has no room yet (design 10, the top bar)', options: [['off', 'Off'], ['bars', 'Bars'], ['ring', 'Ring'], ['pct', '%'], ['context', 'Context']], def: 'off' },
	{ id: 'usageLook', group: 'look', title: 'Style', sub: 'The page, the dock and the widget', options: [['standard', 'Standard'], ['bold', 'Bold'], ['compact', 'Compact']], def: 'standard' },
	// The layouts are usageLayouts.js's list: an organising principle each, the same on the dock and the widget.
	{ id: 'usageDockLayout', group: 'look', title: 'Dock layout', sub: 'How the open dock arranges accounts and windows', options: layouts('dock'), def: 'bands' },
	{ id: 'usageWidgetLayout', group: 'look', title: 'Widget layout', sub: 'The same for the widget, in whatever size it is given. In the app each widget keeps its own', options: layouts('widget'), def: 'table' },
	{ id: 'meter', group: 'look', title: 'Meter', sub: 'A window as a bar, ten segments or a ring, in every layout', options: [['bar', 'Bar'], ['pips', 'Segments'], ['ring', 'Ring']], def: 'bar' },
	{ id: 'usageDensity', group: 'look', title: 'Density', sub: 'Spacing and sizes', options: [['roomy', 'Roomy'], ['tight', 'Tight']], def: 'roomy' },
	{ id: 'usageDetail', group: 'what', title: 'Detail', sub: 'Auto: full in a roomy dock, sparse in a tight one, and in the widget as much as fits. Sparse is the numbers and whatever is near a limit', options: [['auto', 'Auto'], ['sparse', 'Sparse'], ['full', 'Full']], def: 'auto' },
	{ id: 'usageWhich', group: 'what', title: 'Accounts', sub: 'In use: running agents or the default login. The page always lists every one', options: [['use', 'In use'], ['all', 'All']], def: 'use' },
];

export const usagePref = (id) => USAGE_PREFS.find((p) => p.id === id);
/** Every usage choice now, from a reader of remembered choices (lib.js pick). */
export const usagePrefs = (pick) => Object.fromEntries(USAGE_PREFS.map((p) => [p.id, pick(p.id, p.def)]));
