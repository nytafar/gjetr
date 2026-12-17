// What a row's menu offers and what "New agent" starts (#34): the pages draw both themselves and ask the host
// through the app (`req`). The rules are the ones Kotlin's AgentActions.kt and NewAgent.kt had; drawing them
// is gallery/sheets.js.
import type { ShellRequest } from './bridge.ts';
import type { ListData, ListEntry } from './model.ts';

export type MenuAct = 'open' | 'pin' | 'unpin' | 'unread' | 'call' | 'interrupt' | 'stop';

export interface MenuItem {
	act: MenuAct;
	label: string;
	/** Off while the link is down: the host would not hear it. Open works without it. */
	enabled: boolean;
}

/** The menu for a row: open, pin or unpin and mark unread (a terminal), call (a line), interrupt and stop (an agent that is not a Chief of Staff). */
export function menuFor(e: ListEntry, link: 'up' | 'connecting' | 'down' | undefined): MenuItem[] {
	const up = link === undefined || link === 'up';
	const items: MenuItem[] = [{ act: 'open', label: 'Open', enabled: true }];
	if (e.addr) {
		items.push(e.pinned ? { act: 'unpin', label: 'Unpin', enabled: up } : { act: 'pin', label: 'Pin', enabled: up });
		items.push({ act: 'unread', label: 'Mark unread', enabled: up });
	}
	if (e.lineId) items.push({ act: 'call', label: 'Call', enabled: up });
	if (e.addr && !e.cos && e.agent !== 'cos') {
		if (e.state === 'working') items.push({ act: 'interrupt', label: 'Interrupt', enabled: up });
		items.push({ act: 'stop', label: 'Stop', enabled: up });
	}
	return items;
}

/** The host request for a menu item, or null for one the page does itself (open, call). */
export function menuRequest(act: MenuAct, addr: string): ShellRequest | null {
	switch (act) {
		case 'pin':
			return { t: 'term.mark', addr, pinned: true };
		case 'unpin':
			return { t: 'term.mark', addr, pinned: false };
		case 'unread':
			return { t: 'term.mark', addr, unread: true };
		case 'interrupt':
			return { t: 'term.stop', addr, how: 'interrupt' };
		case 'stop':
			return { t: 'term.stop', addr, how: 'kill' };
		default:
			return null;
	}
}

export type StartKind = 'codex' | 'codex-plain' | 'claude' | 'shell';

/** Today's four choices (the full agent list is #42). */
export const START_KINDS: { kind: StartKind; label: string; help?: string }[] = [
	{ kind: 'codex', label: 'Codex', help: 'With the native view' },
	{ kind: 'codex-plain', label: 'Codex (plain terminal)', help: 'Terminal only, no native view' },
	{ kind: 'claude', label: 'Claude' },
	{ kind: 'shell', label: 'Shell' },
];

const rows = (d: ListData): ListEntry[] => [...d.agents, ...d.shells];

/** The machines to start on: the host's list, then any a terminal is on. */
export function startMachines(d: ListData): string[] {
	return [...new Set([...d.machines.map((m) => m.name), ...rows(d).map((e) => e.machine)])].filter((m) => m !== '');
}

/** Where the sheet starts: the space's own machine, else the panels' chosen one, else the first. */
export function startMachine(d: ListData, spaceId: string | undefined, chosen: string | null | undefined): string | undefined {
	const all = startMachines(d);
	const space = spaceId ? d.spaces.find((s) => s.id === spaceId) : undefined;
	const own = space?.machines.find((m) => all.includes(m));
	if (own) return own;
	if (chosen && all.includes(chosen)) return chosen;
	return all[0];
}

/** The folders to offer on [machine]: the space folders first, then the agents' and shells' folders there. */
export function startFolders(d: ListData, machine: string | undefined): string[] {
	const spaces = d.spaces.map((s) => s.folder);
	const cwds = rows(d)
		.filter((e) => machine === undefined || e.machine === machine)
		.map((e) => e.cwd ?? '');
	return [...new Set([...spaces, ...cwds].filter((f) => f.trim() !== ''))];
}

/** A folder's last part, for a suggestion's chip (a Windows path too). */
export function folderLabel(f: string): string {
	const parts = f.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? f;
}

/** The `term.start` for the reader's choices. */
export function startRequest(c: { machine?: string; folder: string; kind: StartKind; spaceId?: string; name?: string }): ShellRequest {
	const name = c.name?.trim().slice(0, 32);
	return {
		t: 'term.start',
		...(c.machine ? { machine: c.machine } : {}),
		cwd: c.folder.trim(),
		agent: c.kind,
		...(c.spaceId ? { spaceId: c.spaceId } : {}),
		...(name ? { name } : {}),
	};
}
