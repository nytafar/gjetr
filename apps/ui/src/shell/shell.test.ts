// The shell pages' end of the bridge (design 07, F3a) against fixtures/bridge/shell, which the app's tests
// (ShellCodecTest.kt) read too; and how the panels arrange what the app sends.
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseShellMessage, ShellClient, ShellRequestError, type PanelMessage, type PrefsMessage, type ShellPageMessage, type ShellRequest, type WorldMessage } from './bridge.ts';
import { applyHostSheet } from '../hostSheet.ts';
import { applySet, liveRows, prefValue, setMessage } from './live.ts';
import { agentRows, findAgents, fromWorld, groupsOf, orderRows, PRESETS, presetFor, stepFrom, type ListEntry } from './model.ts';
import { USAGE_PREFS } from '../gallery/usagePrefs.js';
import { WorkspaceCopy, worldWith, type Term } from './workspace.ts';
import type { SubMessage } from './bridge.ts';
import { startLive } from './live.ts';
import { handFrames } from '../testing/frames.ts';

const dir = new URL('../../../../fixtures/bridge/shell/', import.meta.url);
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
const world = () => parseShellMessage(fixture('app.world')) as WorldMessage;
const prefs = () => parseShellMessage(fixture('app.prefs')) as PrefsMessage;

describe('shell bridge', () => {
	it('reads what the app sends, as an object or a string', () => {
		expect(world().t).toBe('world');
		expect(parseShellMessage(JSON.stringify(fixture('app.world.lines')))?.t).toBe('world');
		expect(prefs().preset).toBe('space');
	});

	it('reads the usage the app sends in the world (design 10), and a world without it', () => {
		const w = parseShellMessage(fixture('app.world.usage')) as WorldMessage;
		expect(world().usage).toBeUndefined();
		const u = w.usage!;
		expect([u.readAt, u.age, u.host, u.total]).toEqual(['13:01', 'fresh', 'desktop', 5]);
		expect(u.accounts.filter((a) => a.inUse).map((a) => `${a.provider} ${a.label}`)).toEqual(['claude private', 'claude work', 'codex private']);
		const spare = u.accounts.find((a) => a.label === 'spare')!;
		expect([spare.state, spare.level, spare.usableAt, spare.tight?.code]).toEqual(['blocked', 'full', '15:40', '5h']);
		const relogin = u.accounts.find((a) => a.state === 'relogin')!;
		expect(relogin.windows[0]).toMatchObject({ percent: null, rolled: '08:30', reset: null });
		expect(relogin.notes).toEqual([{ kind: 'state', level: 'warn', detail: 1, text: 'Needs login on desktop' }]);
		expect(u.accounts[1]!.notes[0]).toEqual({ kind: 'reset', level: 'critical', detail: 1, only: 1, text: '5h resets 14:10' });
		// The rest of the world is the plain one, but for the agent the host says runs on the work account.
		const { usage: _u, ...rest } = w;
		const work = u.accounts.find((a) => a.label === 'work')!.id;
		expect(w.agents.filter((a) => a.account).map((a) => [a.key, a.account])).toEqual([['term:t7', work]]);
		expect({ ...rest, agents: rest.agents.map(({ account: _a, ...a }) => a) }).toEqual(world());
		expect(fromWorld(w).agents.find((a) => a.key === 'term:t7')?.account).toBe(work);
		expect(fromWorld(w).usage).toBe(u);
	});

	it('reads the gallery’s other pictures of usage: trouble, and the morning’s picture with no link', () => {
		const trouble = (parseShellMessage(fixture('app.world.usage.trouble')) as WorldMessage).usage!;
		expect(trouble.accounts.map((a) => [a.label, a.state, a.level])).toEqual([
			['private', 'ok', 'warn'],
			['work', 'blocked', 'full'],
			['spare', 'blocked', 'full'],
			['private', 'relogin', 'ok'],
			['work', 'ok', 'ok'],
		]);
		expect(trouble.accounts[4]!.failing).toEqual({ kind: 'rate-limited', retryAt: '13:15' });
		const old = parseShellMessage(fixture('app.world.usage.old')) as WorldMessage;
		expect([old.link, old.usage!.age, old.usage!.readAt]).toEqual(['down', 'old', '13:01']);
		// Every 5h window has reset since: no figure, and when it reset.
		expect(old.usage!.accounts.map((a) => a.windows[0]!.percent)).toEqual([null, null, null, null, null]);
		expect(old.usage!.accounts[2]!.state).toBe('blockEnded');
	});

	it('reads what the frame puts in a panel, and Back', () => {
		const p = parseShellMessage(fixture('app.panel')) as PanelMessage;
		expect(p).toMatchObject({ t: 'panel', pin: 'undock', voice: { lineId: 'cos', state: 'speaking', elsewhere: true } });
		expect(parseShellMessage(fixture('app.panel.overlay'))).toEqual({ v: 1, t: 'panel', pin: 'dock', voice: null });
		expect(parseShellMessage(fixture('app.back'))?.t).toBe('back');
		expect(parseShellMessage(fixture('app.focus'))).toEqual({ v: 1, t: 'focus', what: 'find' });
		expect(parseShellMessage(fixture('app.step'))).toEqual({ v: 1, t: 'step', by: -1, waiting: true });
		expect(parseShellMessage({ v: 1, t: 'step', by: 2, waiting: true })).toBeNull();
		expect(parseShellMessage({ v: 1, t: 'panel', pin: 'sideways', voice: null })).toBeNull();
		expect(parseShellMessage({ v: 1, t: 'panel', pin: null, voice: { state: 'speaking' } })).toBeNull();
	});

	it('ignores what it cannot act on', () => {
		expect(parseShellMessage('not json')).toBeNull();
		expect(parseShellMessage({ v: 2, t: 'world' })).toBeNull();
		expect(parseShellMessage({ v: 1, t: 'later-thing' })).toBeNull();
		expect(parseShellMessage({ v: 1, t: 'world', now: 1, machines: [] })).toBeNull();
	});

	it('posts what the fixtures hold when the reader picks', () => {
		expect(setMessage('preset', 'space')).toEqual(fixture('page.set.preset'));
		expect(setMessage('machine', 'all')).toEqual(fixture('page.set.machine'));
		expect(setMessage('notify', 'off')).toEqual(fixture('page.set.notify'));
		expect(setMessage('scale', '115')).toEqual(fixture('page.set.scale'));
		expect(setMessage('background', 'on')).toEqual(fixture('page.set.background'));
		expect(setMessage('lock', 'hide')).toEqual(fixture('page.set.lock'));
		expect(setMessage('lock', 'some')).toBeNull();
		// Calls and the phone: hold music, the assistant gesture, the terminal engine.
		expect(setMessage('holdMusicWorking', 'on')).toEqual(fixture('page.set.hold-music'));
		expect(setMessage('holdStream', ' https://radio.example.net/live.mp3 ')).toEqual(fixture('page.set.hold-stream'));
		expect(setMessage('holdStream', '  ')).toBeNull();
		expect(setMessage('assist', 'callCos')).toEqual(fixture('page.set.assist'));
		expect(setMessage('assist', 'dance')).toBeNull();
		expect(setMessage('terminalEngine', 'termlib')).toEqual(fixture('page.set.terminal-engine'));
		expect(setMessage('terminalEngine', 'xterm')).toBeNull();
		expect(setMessage('terminalEngine', 'gtkghostty', ['ghostty-rs', 'gtkghostty'])).toMatchObject({ value: 'gtkghostty' });
		expect(setMessage('terminalEngine', 'termlib', ['ghostty-rs', 'gtkghostty'])).toBeNull();
		expect(setMessage('keepAwake', 'charging')).toEqual({ v: 1, t: 'set', name: 'keepAwake', value: 'charging' });
		expect(setMessage('keepAwake', 'sometimes')).toBeNull();
		expect(setMessage('filters', 'menus')).toEqual({ v: 1, t: 'set', name: 'filters', value: 'menus' });
		expect(setMessage('filters', 'tabs')).toBeNull();
		expect(setMessage('termKeys', 'mac')).toEqual({ v: 1, t: 'set', name: 'termKeys', value: 'mac' });
		expect(setMessage('termKeys', 'emoji')).toBeNull();
		// What the host stores goes as a request, so a refusal can say so: never a set.
		expect(setMessage('requireTap', 'on')).toBeNull();
		expect(setMessage('parkAfter', '30')).toBeNull();
		expect(setMessage('usageDock', 'open')).toEqual(fixture('page.set.usage-dock'));
		expect(setMessage('meter', 'ring')).toEqual({ v: 1, t: 'set', name: 'meter', value: 'ring' });
		// Usage's top bar is held back, and the widget's layout is each widget's own.
		expect(setMessage('usageBar', 'ring')).toBeNull();
		expect(setMessage('usageWidgetLayout', 'side')).toBeNull();
		// The gallery's own choices are not the app's.
		expect(setMessage('machines', '1')).toBeNull();
		expect(setMessage('page', 'notifications')).toBeNull();
	});

	it('has a page message for every fixture, each with a type the app knows', () => {
		const known = new Set<ShellPageMessage['t']>(['ready', 'resync', 'req', 'open', 'call', 'set', 'go', 'zones', 'pin', 'voice', 'depth']);
		const pages = readdirSync(dir).filter((f) => f.startsWith('page.'));
		expect(pages.length).toBeGreaterThan(8);
		for (const f of pages) {
			const m = fixture(f.replace(/\.json$/, '')) as ShellPageMessage;
			expect(m.v).toBe(1);
			expect(known.has(m.t)).toBe(true);
		}
	});

	it('reads the app’s prefs as the gallery spells them', () => {
		const p = prefs();
		expect(prefValue(p, 'machine')).toBe('desktop');
		expect(prefValue(p, 'notify')).toBe('off');
		expect(prefValue(p, 'scale')).toBe('115');
		// The theme that applies, resolved by the app, and the choices behind it (ADR-0016).
		expect(prefValue(p, 'theme')).toBe('default');
		expect(prefValue(p, 'mode')).toBe('light');
		expect(prefValue(p, 'dens')).toBe('standard');
		expect(prefValue(p, 'oled')).toBe('0');
		expect(prefValue(p, 'appearance')).toBe('auto');
		expect(prefValue(p, 'lightTheme')).toBe('default');
		expect(prefValue(p, 'oledBlack')).toBe('off');
		expect(prefValue(p, 'densityAxis')).toBe('auto');
		expect(prefValue(p, 'termColors')).toBe('theme');
		// The fonts: settings apart from the theme, each the choice and what applies.
		expect([prefValue(p, 'fontUi'), prefValue(p, 'fontRead'), prefValue(p, 'fontMono')]).toEqual(['plex', 'literata', 'iosevka']);
		expect(applySet(p, { v: 1, t: 'set', name: 'fontRead', value: 'ui' }).fontRead).toBe('ui');
		expect(setMessage('fontUi', 'space')).toEqual({ v: 1, t: 'set', name: 'fontUi', value: 'space' });
		expect(setMessage('fontRead', 'ui')).toEqual({ v: 1, t: 'set', name: 'fontRead', value: 'ui' });
		expect(setMessage('fontMono', 'geist')).toBeNull();
		expect(setMessage('fontUi', 'iosevka')).toBeNull();
		expect(p.resolved).toBe('dag');
		expect(p.hostTheme).toBeNull();
		expect(prefValue(p, 'machines')).toBeUndefined();
		// What is sent (F3b): on and off as the gallery's switches spell them, and the lock screen.
		expect(prefValue(p, 'done')).toBe('off');
		expect(prefValue(p, 'background')).toBe('on');
		expect(prefValue(p, 'lock')).toBe('hide');
		expect(p.battery).toBe('optimized');
		// Turning notifications on ends a mute in the page's copy too.
		expect(applySet({ ...p, muteUntil: 5 }, { v: 1, t: 'set', name: 'notify', value: true }).muteUntil).toBeNull();
		expect(prefValue({ ...p, machine: null }, 'machine')).toBe('all');
		// Usage (design 10): the keys and values of usagePrefs.js, but for the two the app does not keep.
		expect(prefValue(p, 'usageNote')).toBe('near');
		expect(prefValue(p, 'meter')).toBe('ring');
		for (const pref of USAGE_PREFS) {
			const v = prefValue(p, pref.id);
			if (pref.id === 'usageBar' || pref.id === 'usageWidgetLayout') expect(v).toBeUndefined();
			else expect(pref.options.map(([o]) => o)).toContain(v);
		}
		// Picking applies at once as far as the page can tell; auto waits for the app to say which.
		const dark = applySet({ ...p, darkTheme: 'melange', oledBlack: true }, { v: 1, t: 'set', name: 'appearance', value: 'dark' });
		expect([dark.mode, dark.resolved, dark.theme, dark.oled]).toEqual(['dark', 'natt', 'melange', true]);
		expect(applySet(p, { v: 1, t: 'set', name: 'appearance', value: 'auto' }).mode).toBe('light');
		expect(applySet(p, { v: 1, t: 'set', name: 'lightTheme', value: 'claude' }).theme).toBe('claude');
		expect(applySet(p, { v: 1, t: 'set', name: 'darkTheme', value: 'miasma' }).theme).toBe('default');
		expect(applySet(p, { v: 1, t: 'set', name: 'oledBlack', value: true }).oled).toBe(false);
		expect(applySet(p, { v: 1, t: 'set', name: 'densityAxis', value: 'airy' }).dens).toBe('airy');
		expect(applySet(p, { v: 1, t: 'set', name: 'densityAxis', value: 'auto' }).dens).toBe('standard');
		expect(applySet(p, { v: 1, t: 'set', name: 'readingSize', value: 'l' }).read).toBe('l');
		// What goes to the app: only values it takes; the resolved ones are the app's, not settable.
		expect(setMessage('appearance', 'dark')).toEqual({ v: 1, t: 'set', name: 'appearance', value: 'dark' });
		expect(setMessage('appearance', 'system')).toBeNull();
		expect(setMessage('oledBlack', 'on')).toEqual({ v: 1, t: 'set', name: 'oledBlack', value: true });
		expect(setMessage('lightTheme', 'omarchy')).toEqual({ v: 1, t: 'set', name: 'lightTheme', value: 'omarchy' });
		expect(setMessage('lightTheme', '"><x')).toBeNull();
		expect(setMessage('termColors', 'solarized')).toBeNull();
		expect(setMessage('dens', 'airy')).toBeNull();
		expect(setMessage('theme', 'natt')).toBeNull();
		// Calls and the phone, and what the host stores.
		expect(prefValue(p, 'holdMusic')).toBe('on');
		expect(prefValue(p, 'holdMusicWorking')).toBe('off');
		expect(prefValue(p, 'holdStream')).toBe(p.holdStreams[1]!.url);
		expect(prefValue(p, 'assist')).toBe('openApp');
		expect(prefValue(p, 'terminalEngine')).toBe('ghostty');
		expect([p.requireTap, p.parkAfter, p.hostVersion, p.assistant]).toEqual([true, 15, '0.1.0', false]);
	});

	it('draws the host’s live provider per kind of line by its own names, and none from a host that offers no choice', () => {
		// The fixture's host offers no choice: the group is hidden.
		expect(prefs().live).toBeUndefined();
		expect(liveRows(prefs())).toBeNull();
		const p = parseShellMessage({
			...prefs(),
			live: { cos: 'fused', codex: 'stock-music', claude: 'mediated' },
			liveOptions: { cos: ['fused', 'stock'], codex: ['fused', 'stock', 'stock-music', 'mediated'], claude: ['mediated'] },
		}) as PrefsMessage;
		const rows = liveRows(p)!;
		expect(rows.map((r) => [r.kind, r.label, r.value, r.fixed])).toEqual([
			['cos', 'Chief of Staff', 'fused', false],
			['codex', 'Codex sessions', 'stock-music', false],
			['claude', 'Claude Code', 'mediated', true],
		]);
		expect(rows[1]!.options).toEqual(['fused', 'stock', 'stock-music', 'mediated']);
		// What runs is shown even when the host no longer offers it, and without options it is all there is.
		expect(liveRows({ live: { cos: 'old-one', codex: 'fused', claude: 'mediated' }, liveOptions: { cos: ['fused'], codex: ['fused'], claude: [] } })![0]!.options).toEqual(['fused', 'old-one']);
		expect(liveRows({ live: { cos: 'fused', codex: 'fused', claude: 'mediated' } })!.every((r) => r.fixed)).toBe(true);
		// It is the host's, so it goes as a request, never a set.
		expect(setMessage('live', 'stock')).toBeNull();
		expect(setMessage('live:codex', 'stock')).toBeNull();
		const req: ShellRequest = { t: 'host.setting', live: { kind: 'codex', provider: 'stock-bare' } };
		expect(req.t).toBe('host.setting');
	});
});

describe('the lists from the app’s world', () => {
	it('steps through the list from the row in the middle, and round among those that wait', () => {
		const keys = ['a', 'b', 'c'];
		expect([stepFrom(keys, 'a', 1), stepFrom(keys, 'c', 1), stepFrom(keys, 'a', -1)]).toEqual(['b', null, null]);
		expect([stepFrom(keys, 'c', 1, true), stepFrom(keys, 'a', -1, true)]).toEqual(['a', 'c']);
		expect([stepFrom(keys, null, 1), stepFrom(keys, 'x', -1), stepFrom([], 'x', 1), stepFrom(['x'], 'x', 1, true)]).toEqual(['a', 'c', null, null]);
	});

	it('finds agents by every word, on any machine', () => {
		const d = fromWorld(world());
		const one = d.agents.find((a) => a.machine === 'studio')!;
		expect(findAgents(d, '')).toHaveLength(d.agents.length);
		expect(findAgents(d, `STUDIO ${one.name.slice(0, 3)}`).map((a) => a.key)).toContain(one.key);
		expect(findAgents(d, `${one.name} nowhere`)).toEqual([]);
	});

	it('counts ages from the app’s clock, and places every space under a machine', () => {
		const d = fromWorld(world());
		const t7 = d.agents.find((x) => x.key === 'term:t7')!;
		expect(t7.min).toBe(3);
		expect(d.agents.find((x) => x.key === 'term:t12')!.where).toBe('/home/user/code/gjetr-live');
		expect(d.cos[0]).toMatchObject({ cos: true, min: null, note: 'CoS' });
		const vault = d.spaces.find((s) => s.id === 'sp-vault')!;
		expect(vault.machines.sort()).toEqual(['desktop', 'studio']);
		// An empty space without a name: its folder's name, under the host's own machine.
		expect(d.spaces.find((s) => s.id === 'sp-empty')).toMatchObject({ name: 'scratch', machines: ['desktop'] });
		expect(d).toMatchObject({ current: 'term:t7', host: 'desktop', link: 'up' });
	});

	it('arranges Needs me, Space and Recent', () => {
		const d = fromWorld(world());
		const keys = (preset: string) => groupsOf(d.agents, PRESETS[preset]!.group, d).map((g) => [g.title, g.items.map((x) => x.key)]);
		expect(keys('needs')).toEqual([
			['Needs you', ['term:t7']],
			['Done', ['term:studio/t3']],
			['Working', ['term:t12']],
		]);
		expect(keys('space')).toEqual([
			['vault', ['term:t7', 'term:studio/t3']],
			['No space', ['term:t12']],
		]);
		const recent = groupsOf(d.agents, 'none', d)[0]!;
		expect(orderRows(recent.items, 'recent', d.agents).map((r) => r.entry.key)).toEqual(['term:t7', 'term:t12', 'term:studio/t3']);
	});

	it('falls back to Needs me where by machine has no meaning', () => {
		expect(presetFor('machine', true)).toBe('machine');
		expect(presetFor('machine', false)).toBe('needs');
		expect(presetFor('nonsense', true)).toBe('needs');
	});

	it('puts a worker under its parent, and names a parent that is elsewhere', () => {
		const e = (addr: string, extra: Partial<ListEntry> = {}): ListEntry => ({ key: `term:${addr}`, addr, machine: 'desktop', name: addr, state: 'working', pinned: false, min: 1, ...extra });
		const parent = e('t1', { min: 9 });
		const worker = e('t2', { parent: 't1', min: 0 });
		const lone = e('t3', { parent: 't1', state: 'done' });
		const all = [parent, worker, lone];
		expect(orderRows([parent, worker], 'attention', all).map((r) => [r.entry.addr, r.child])).toEqual([
			['t1', false],
			['t2', true],
		]);
		expect(orderRows([lone], 'attention', all)).toEqual([{ entry: lone, child: false, parentName: 't1' }]);
		// A loop in the data does not hang the panel.
		const a = e('a', { parent: 'b' });
		const b = e('b', { parent: 'a' });
		expect(orderRows([a, b], 'attention', [a, b]).length).toBeLessThanOrEqual(2);
	});
});

describe('the page’s own workspace (protocol 3)', () => {
	const sub = () => parseShellMessage(fixture('app.sub.workspace')) as SubMessage;
	const base = () => parseShellMessage(fixture('app.world.base')) as WorldMessage;
	const held = () => {
		const ws = new WorkspaceCopy();
		const m = sub();
		expect(ws.apply(m.m, m.m.body)).toBe('ok');
		return ws;
	};

	it('makes the app’s world with the workspace in it the world Kotlin made before (the same fixture)', () => {
		expect(worldWith(base(), held().view)).toEqual(world());
	});

	it('draws the app’s world, lines for agents, while it has no workspace', () => {
		expect(worldWith(base(), null)).toEqual(base());
	});

	it('puts in the usage accounts that come with the workspace', () => {
		const ws = held();
		const view = ws.view!;
		const usage = parseShellMessage(fixture('app.world.usage')) as WorldMessage;
		const terms = view.terms.map((t) => (t.addr === 't7' ? { ...t, account: '1d7be0c35a9f2264' } : t));
		expect(worldWith({ ...base(), usage: usage.usage }, { ...view, terms })).toEqual(usage);
	});

	it('applies a patch that follows, and asks again for one that does not', () => {
		const ws = held();
		const head = sub().m;
		const t7 = ws.view!.terms.find((t) => t.addr === 't7')!;
		const renamed: Term = { ...t7, name: 'renamed' };
		expect(ws.apply({ t: 'sub.patch', epoch: head.epoch, rev: head.rev! + 1 }, { terms: [renamed], removed: ['t9'] })).toBe('ok');
		expect(ws.view!.terms.find((t) => t.addr === 't7')!.name).toBe('renamed');
		expect(ws.view!.terms.some((t) => t.addr === 't9')).toBe(false);
		expect(ws.apply({ t: 'sub.patch', epoch: head.epoch, rev: head.rev! + 3 }, {})).toBe('resync');
		// Until the next snapshot, the rest of the gap is dropped quietly.
		expect(ws.apply({ t: 'sub.patch', epoch: head.epoch, rev: head.rev! + 4 }, {})).toBe('ok');
		expect(ws.apply({ t: 'sub.patch', epoch: 'other', rev: 1 }, {})).toBe('ok');
		const again = sub();
		expect(ws.apply(again.m, again.m.body)).toBe('ok');
		expect(ws.apply({ t: 'sub.patch', epoch: 'other', rev: head.rev! + 1 }, {})).toBe('resync');
		expect(ws.apply({ t: 'sub.end', code: 'host' }, null)).toBe('ok');
		expect(ws.view).toBeNull();
	});
});

describe('the fused Chief of Staff’s TUI (the host’s sequence, apps/host cosWorkspace.test.ts)', () => {
	const steps = () => (fixture('app.sub.workspace.cos') as unknown[]).map((m) => parseShellMessage(m) as SubMessage);
	const base = (cos: Partial<WorldMessage['cos'][number]> = {}): WorldMessage => {
		const b = parseShellMessage(fixture('app.world.base')) as WorldMessage;
		return { ...b, cos: b.cos.map((c) => ({ ...c, state: 'idle', ...cos })) };
	};
	/** The agents panel after each message: its rows, the CoS spot, and what the workspace panel lists. */
	const panels = (b: WorldMessage) => {
		const ws = new WorkspaceCopy();
		return steps().map((m) => {
			expect(ws.apply(m.m, m.m.body)).toBe('ok');
			const d = fromWorld(worldWith(b, ws.view));
			const spot = d.cos[0];
			return { rows: agentRows(d).map((x) => x.addr), spot: spot && [spot.key, spot.state, spot.msg], terminals: d.agents.map((x) => x.addr) };
		});
	};

	it('shows the CoS once in the agents panel while its TUI keeps its address in the workspace', () => {
		expect(panels(base())).toEqual([
			// No TUI yet: nothing is on the CoS line, so nothing changes (the server is its own terminal).
			{ rows: ['srv', 't7'], spot: ['line:cos', 'idle', undefined], terminals: ['srv', 't7'] },
			// The TUI waits on an approval: the CoS row says so, and the TUI is no row of its own.
			{ rows: ['t7'], spot: ['line:cos', 'blocked', 'Run npm test?'], terminals: ['t7', 'tui'] },
			// A new address on the same line: still the one row.
			{ rows: ['t7'], spot: ['line:cos', 'working', undefined], terminals: ['t7', 'tui2'] },
			// The TUI is gone: the CoS row is the line's own again.
			{ rows: ['t7', 'srv2'], spot: ['line:cos', 'idle', undefined], terminals: ['t7', 'srv2'] },
		]);
	});

	it('still names the TUI as the parent of an agent the CoS started from it', () => {
		const ws = new WorkspaceCopy();
		for (const m of steps().slice(0, 2)) ws.apply(m.m, m.m.body);
		const view = ws.view!;
		const worker: Term = { ...view.terms.find((t) => t.addr === 't7')!, addr: 't8', parent: 'tui' };
		const d = fromWorld(worldWith(base(), { ...view, terms: [...view.terms, worker] }));
		const rows = agentRows(d);
		expect(rows.map((x) => x.addr)).toEqual(['t7', 't8']);
		expect(orderRows(rows, 'attention', d.agents).find((r) => r.entry.addr === 't8')).toMatchObject({ child: false, parentName: 'pernille' });
	});

	it('leaves the TUI on a CoS line out of the panel search too', () => {
		const ws = new WorkspaceCopy();
		for (const m of steps().slice(0, 2)) ws.apply(m.m, m.m.body);
		const d = fromWorld(worldWith(base(), ws.view!));
		expect(d.agents.map((x) => x.addr)).toContain('tui');
		expect(findAgents(d, '').map((x) => x.addr)).toEqual(agentRows(d).map((x) => x.addr));
		expect(findAgents(d, 'pernille').map((x) => x.addr)).not.toContain('tui');
	});

	it('keeps the line’s own state when it is the more urgent', () => {
		expect(panels(base({ state: 'blocked', msg: 'Answer the delegation' }))[2]!.spot).toEqual(['line:cos', 'blocked', 'Answer the delegation']);
	});

	it('leaves a terminal on a line the app does not list as a CoS as a row of its own', () => {
		expect(panels({ ...base(), cos: [] })[1]!.rows).toEqual(['t7', 'tui']);
		expect(panels(base({ lineId: 'other', key: 'line:other' }))[1]!.rows).toEqual(['t7', 'tui']);
	});
});

describe('a page’s requests to the host', () => {
	const fake = () => {
		const sent: string[] = [];
		const port = { postMessage: (m: string) => sent.push(m), onmessage: null as ((e: { data: unknown }) => void) | null };
		const client = new ShellClient(port, () => {});
		return { sent, port, client };
	};
	const reply = (name: string, id: string) => ({ data: JSON.stringify({ ...(fixture(name) as object), id }) });

	it('reads every reply the app sends', () => {
		for (const name of ['app.reply.started', 'app.reply.ack', 'app.reply.error', 'app.reply.unsupported', 'app.reply.hook']) expect(parseShellMessage(fixture(name))?.t).toBe('reply');
	});

	it('asks the app for the host’s settings and Claude’s hook as the fixtures hold them', async () => {
		const { sent, port, client } = fake();
		for (const name of ['page.req.host-setting', 'page.req.claude-hook']) {
			const want = fixture(name) as { body: ShellRequest };
			void client.request(want.body).catch(() => {});
			expect({ ...JSON.parse(sent.at(-1)!), id: 'x' }).toEqual({ ...(want as object), id: 'x' });
		}
		const hook = client.request({ t: 'claude.hook', machine: 'studio', action: 'check' });
		port.onmessage!(reply('app.reply.hook', JSON.parse(sent.at(-1)!).id));
		expect(await hook).toMatchObject({ machine: 'studio', state: 'installed' });
	});

	it('sends a request as the fixture holds it and resolves with the host’s answer', async () => {
		const { sent, port, client } = fake();
		const want = fixture('page.req.term-start') as { body: unknown };
		const answer = client.request(want.body as never);
		const posted = JSON.parse(sent[0]!);
		expect({ ...posted, id: 'x' }).toEqual({ ...(want as object), id: 'x' });
		port.onmessage!(reply('app.reply.started', posted.id));
		expect(await answer).toEqual({ addr: 'studio/t4', lineId: 'hc:studio/t4' });
	});

	it('rejects with the host’s code, and ignores a reply that is not its own', async () => {
		const { sent, port, client } = fake();
		const answer = client.request({ t: 'term.stop', addr: 't7', how: 'kill' });
		const id = JSON.parse(sent[0]!).id;
		port.onmessage!(reply('app.reply.ack', 'someone-else'));
		port.onmessage!(reply('app.reply.error', id));
		await expect(answer).rejects.toEqual(new ShellRequestError('unknown-terminal', 'No terminal t7.'));
		await expect(answer).rejects.toHaveProperty('code', 'unknown-terminal');
	});
});

describe('the host’s theme on the page', () => {
	/** Just enough of a document: one head, elements found by id. */
	function fakeDoc() {
		const kids: Array<{ id: string; textContent: string; remove(): void }> = [];
		const doc = {
			head: { appendChild: (e: (typeof kids)[number]) => kids.push(e) },
			getElementById: (id: string) => kids.find((k) => k.id === id) ?? null,
			createElement: () => {
				const e = { id: '', textContent: '', remove: () => kids.splice(kids.indexOf(e), 1) };
				return e;
			},
		};
		return { doc: doc as unknown as Document, kids };
	}

	it('puts the sheet in once, replaces its text, and takes it out when the host has none', () => {
		const { doc, kids } = fakeDoc();
		const css = ":root[data-theme='omarchy'][data-mode='dark'] {\n\t--gj-surface: #222222;\n}\n";
		applyHostSheet(doc, css);
		applyHostSheet(doc, css);
		expect(kids).toHaveLength(1);
		expect(kids[0]).toMatchObject({ id: 'gj-host-theme', textContent: css });
		applyHostSheet(doc, css.replace('222222', '333333'));
		expect(kids[0]!.textContent).toContain('#333333');
		applyHostSheet(doc, null);
		expect(kids).toHaveLength(0);
	});
});

describe('a live page draws at most once per frame', () => {
	function page() {
		const frames = handFrames();
		const port = { postMessage: () => {}, onmessage: null as ((e: { data: unknown }) => void) | null };
		vi.stubGlobal('window', { gjetrBridge: port });
		vi.stubGlobal('document', { getElementById: () => null });
		const drawn: string[] = [];
		const live = startLive((kind) => drawn.push(kind), frames.clock)!;
		const send = (m: unknown) => port.onmessage!({ data: JSON.stringify(m) });
		send(fixture('app.prefs'));
		send(fixture('app.world.base'));
		const snap = fixture('app.sub.workspace') as { m: { epoch: string; rev: number; body: { terms: Term[] } } };
		send(snap);
		let rev = snap.m.rev;
		const patch = (term: Partial<Term>) => send({ v: 1, t: 'sub', m: { t: 'sub.patch', epoch: snap.m.epoch, rev: ++rev, body: { terms: [{ ...snap.m.body.terms[0]!, ...term }] } } });
		return { frames, live, drawn, send, patch };
	}
	afterEach(() => vi.unstubAllGlobals());

	it('draws 200 waiting patches once, on the newest', () => {
		const { frames, live, drawn, patch } = page();
		frames.run();
		expect(drawn).toHaveLength(1);
		for (let i = 0; i < 200; i++) patch({ name: `name ${i}` });
		expect(drawn).toHaveLength(1);
		frames.run();
		expect(drawn).toEqual(['world', 'world']);
		expect([...live.data!.agents, ...live.data!.shells].some((x) => x.name === 'name 199')).toBe(true);
	});

	it('says panel only when nothing but the panel moved', () => {
		const { frames, drawn, send, patch } = page();
		frames.run();
		drawn.length = 0;
		send(fixture('app.panel'));
		frames.run();
		expect(drawn).toEqual(['panel']);
		patch({ name: 'x' });
		send(fixture('app.panel'));
		frames.run();
		expect(drawn).toEqual(['panel', 'world']);
	});

	it('draws what waits before a step, which goes by the rows drawn', () => {
		const { frames, drawn, send, patch } = page();
		frames.run();
		drawn.length = 0;
		patch({ name: 'x' });
		send(fixture('app.step'));
		expect(drawn).toEqual(['world', 'step']);
		frames.run();
		expect(drawn).toHaveLength(2);
	});
});
