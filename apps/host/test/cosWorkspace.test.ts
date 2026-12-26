// The fused Chief of Staff's Codex TUI in the workspace, from hc through the host's line rule to what the
// app and its pages receive. The host writes the subscription messages a page would get to
// fixtures/bridge/shell/app.sub.workspace.cos.json; the pages' test (apps/ui shell.test.ts) and the
// app's test (PhoneLogicTest.kt) read the same file, so the three ends agree on one sequence.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fakeClock, type HostBody } from '@gjetr/protocol';
import { fakeCore } from '@gjetr/hc/testing';
import { workspaceLineIdOf } from '@gjetr/targets-hc';
import { startHerdr } from '../src/herdr/hub.ts';
import { workspaceFeed } from '../src/herdr/workspaceFeed.ts';
import { cosLineIdOf } from '../src/session/cosSession.ts';
import { L, type ManagedBinding } from '../src/session/managed.ts';

const FIXTURE = new URL('../../../fixtures/bridge/shell/app.sub.workspace.cos.json', import.meta.url);
const flush = async (n = 40) => {
	for (let i = 0; i < n; i++) await Promise.resolve();
};

const CHIEF = '/h/chief';
const server = (address: string, id: string) => ({
	address, state: 'live', argv: ['codex', 'app-server'], cwd: CHIEF, turn: 0,
	labels: { [L.id]: id, [L.role]: 'server', [L.cos]: CHIEF },
});
const tui = (address: string, id: string, srv: string, status: Record<string, unknown>) => ({
	address, state: 'live', argv: ['codex', 'resume'], cwd: CHIEF, name: 'pernille', turn: 3, reported: true, status_ms: Date.parse('2026-12-18T12:00:00Z'), ...status,
	labels: { [L.id]: id, [L.role]: 'tui', 'gjetr.codex.server': srv, [L.cos]: CHIEF },
});
const binding = (srv: string, tuiAddr: string | null): ManagedBinding => ({
	bindingId: 'b1', gen: 1, sock: '/run/b1.sock', bin: '/bin/codex', version: '0.178.0', scope: `cwd:${CHIEF}`,
	thread: 'th-1', server: srv, tui: tuiAddr, name: 'pernille', cwd: CHIEF, local: true, cos: CHIEF,
});

describe('the fused CoS TUI in the workspace', () => {
	it('is on the stable CoS line while it runs, follows a new address, and leaves the line with the TUI', async () => {
		const core = fakeCore({
			terminals: [
				server('srv', 'b1'),
				{ address: 't7', state: 'live', argv: ['claude'], cwd: '/w', name: 'parser', turn: 1, labels: {} },
			],
		});
		const clock = fakeClock(Date.parse('2026-12-18T12:00:00Z'));
		const hub = startHerdr({ spawn: core.spawn, clock });
		await flush();
		let live: ManagedBinding | null = binding('srv', null);
		const cos = { binding: () => live };
		const feed = workspaceFeed({
			state: hub.state, clock, hostName: 'desktop', extras: () => ({}),
			lineIdOf: cosLineIdOf(workspaceLineIdOf(hub.state), cos, 'cos'),
			// As the session service hides a managed server once its binding has a TUI.
			hidden: (t) => t.labels[L.role] === 'server' && live?.server === t.address && !!live.tui,
		});
		const got: HostBody[] = [];
		feed.join((b) => got.push(b));
		const step = async (f: () => void) => {
			f();
			feed.touch();
			await flush();
			clock.advance(250);
			await flush();
		};

		// The TUI starts and waits on an approval.
		await step(() => {
			core.emit('created', 'tui', tui('tui', 'b1', 'srv', { status: { state: 'blocked', app: 'codex', kind: 'approval', msg: 'Run npm test?' } }));
			live = binding('srv', 'tui');
		});
		// The CoS's Codex is started again: a new server and TUI, the same line.
		await step(() => {
			core.emit('removed', 'tui', {});
			core.emit('removed', 'srv', {});
			core.emit('created', 'srv2', server('srv2', 'b2'));
			core.emit('created', 'tui2', tui('tui2', 'b2', 'srv2', { status: { state: 'working', app: 'codex' } }));
			live = { ...binding('srv2', 'tui2'), bindingId: 'b2' };
		});
		// The TUI is gone; the session runs on its server without one.
		await step(() => {
			core.emit('removed', 'tui2', {});
			live = { ...binding('srv2', null), bindingId: 'b2' };
		});

		const lines = (b: HostBody) => ('terms' in b ? (b.terms ?? []) : []).map((t) => [t.addr, t.lineId ?? null]);
		expect(got.map((b) => [b.t, lines(b), 'removed' in b ? b.removed : undefined])).toEqual([
			['workspace', [['srv', 'hc:srv'], ['t7', 'hc:t7']], undefined],
			['workspace.patch', [['tui', 'cos']], ['srv']],
			['workspace.patch', [['tui2', 'cos']], ['tui']],
			['workspace.patch', [['srv2', 'hc:srv2']], ['tui2']],
		]);

		// What a page receives, as the protocol 3 link passes it on (link3.ts) and the app hands it over.
		const pageMessages = got.map((b) => b as Extract<HostBody, { t: 'workspace' | 'workspace.patch' }>).map(({ t, rev, ...body }) => ({ v: 1, t: 'sub', m: { t: t === 'workspace' ? 'sub.snap' : 'sub.patch', epoch: 'e1', rev, body } }));
		if (!existsSync(FIXTURE) && process.env.WRITE_FIXTURES) writeFileSync(FIXTURE, `${JSON.stringify(pageMessages, null, 2)}\n`);
		expect(pageMessages).toEqual(JSON.parse(readFileSync(FIXTURE, 'utf8')));
		feed.close();
	});
});
