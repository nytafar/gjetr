// A row's menu and New agent (#34), against the same world the panels draw (fixtures/bridge/shell/app.world).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseShellMessage, type WorldMessage } from './bridge.ts';
import { fromWorld, type ListEntry } from './model.ts';
import { folderLabel, menuFor, menuRequest, startFolders, startMachine, startMachines, startRequest } from './actions.ts';

const dir = new URL('../../../../fixtures/bridge/shell/', import.meta.url);
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
const data = () => fromWorld(parseShellMessage(fixture('app.world')) as WorldMessage);
const entry = (key: string): ListEntry => {
	const d = data();
	return [...d.agents, ...d.shells, ...d.cos].find((e) => e.key === key)!;
};
const acts = (e: ListEntry, link?: 'up' | 'down') => menuFor(e, link).map((i) => i.act);

describe('a row’s menu', () => {
	it('offers what the row can do: an agent, a Chief of Staff', () => {
		const agent = { ...entry('term:t7'), state: 'working' as const, pinned: false, lineId: 'hc:t7' };
		expect(acts(agent)).toEqual(['open', 'pin', 'unread', 'call', 'interrupt', 'stop']);
		expect(acts({ ...agent, state: 'idle', pinned: true, lineId: undefined })).toEqual(['open', 'unpin', 'unread', 'stop']);
		expect(acts(entry('line:cos'))).toEqual(['open', 'call']);
	});

	it('keeps only Open while the link is down', () => {
		const items = menuFor({ ...entry('term:t7'), state: 'working' }, 'down');
		expect(items.filter((i) => i.enabled).map((i) => i.act)).toEqual(['open']);
	});

	it('asks the host as the fixtures hold it', () => {
		expect(menuRequest('pin', 't7')).toEqual((fixture('page.req.term-mark') as { body: unknown }).body);
		expect(menuRequest('stop', 't7')).toEqual((fixture('page.req.term-stop') as { body: unknown }).body);
		expect(menuRequest('unread', 't7')).toEqual({ t: 'term.mark', addr: 't7', unread: true });
		expect(menuRequest('interrupt', 't7')).toEqual({ t: 'term.stop', addr: 't7', how: 'interrupt' });
		expect(menuRequest('open', 't7')).toBeNull();
	});
});

describe('New agent', () => {
	it('offers the host’s machines and starts on the space’s own, else the chosen one', () => {
		const d = data();
		expect(startMachines(d)).toEqual(['desktop', 'mac', 'studio']);
		const vault = d.spaces.find((s) => s.id === 'sp-vault')!;
		expect(startMachine(d, 'sp-vault', 'studio')).toBe(vault.machines[0]);
		expect(startMachine(d, undefined, 'studio')).toBe('studio');
		expect(startMachine(d, undefined, 'nowhere')).toBe('desktop');
	});

	it('offers the space folders first, then the folders the machine’s terminals are in', () => {
		const d = data();
		const on = startFolders(d, 'desktop');
		expect(on.slice(0, 2)).toEqual(d.spaces.map((s) => s.folder));
		expect(new Set(on).size).toBe(on.length);
		for (const e of [...d.agents, ...d.shells].filter((x) => x.machine === 'desktop' && x.cwd)) expect(on).toContain(e.cwd);
		expect(folderLabel('/home/user/vault/')).toBe('vault');
		expect(folderLabel('C:\\Users\\marti\\Myrvann')).toBe('Myrvann');
	});

	it('starts as the fixture holds it, and leaves out what was not chosen', () => {
		const want = (fixture('page.req.term-start') as { body: unknown }).body;
		expect(startRequest({ machine: 'studio', folder: ' /home/user/vault ', kind: 'codex', spaceId: 'sp-vault', name: ' review ' })).toEqual(want);
		expect(startRequest({ folder: '/tmp', kind: 'shell', name: '  ' })).toEqual({ t: 'term.start', cwd: '/tmp', agent: 'shell' });
	});
});
