// term.start from the phone: the host's own machine, named, is this machine (managed Codex starts
// here); another machine still waits for ssh.
import { describe, expect, it } from 'vitest';
import type { FeatureMessage } from '@gjetr-live/engine';
import { HerdrState } from '@gjetr-live/herdr';
import { fakeClock, hostMessage, parseHostMessage, type HostBody, type HostMessage } from '@gjetr-live/protocol';
import type { ManagedCodex } from '../src/session/managed.ts';
import { createSessionService, WHY } from '../src/session/service.ts';

async function setup() {
	const clock = fakeClock(0);
	const herdr = new HerdrState();
	herdr.apply({ kind: 'snapshot', seq: 1, terminals: [] });
	const started: string[] = [];
	const svc = createSessionService({
		herdr, request: (async () => ({})) as never, clock, hostId: 'desktop',
		connectCodex: () => Promise.reject(new Error('none')),
		managed: { start: async (o: { cwd: string }) => (started.push(o.cwd), { addr: 't9', bindingId: 'b' }) } as unknown as ManagedCodex,
		settings: { get: () => ({ requireTap: false, parkAfterSec: 15 }), set: () => {} },
	});
	const inbox: HostMessage[] = [];
	const fs = svc.join({ device: { id: 'p', kind: 'phone', name: 'Pixel' }, features: new Set(['workspace', 'term', 'session', 'ui']), send: (b: HostBody) => inbox.push(parseHostMessage(JSON.parse(JSON.stringify(hostMessage(b))))!), sendBinary: () => {} });
	const send = async (m: Record<string, unknown>) => {
		fs.message({ v: 1, ...m } as unknown as FeatureMessage);
		for (let i = 0; i < 40; i++) await Promise.resolve();
	};
	return { send, inbox, started };
}

describe('term.start: managed Codex', () => {
	it("starts on the host's own machine when the phone names it", async () => {
		const t = await setup();
		await t.send({ t: 'term.start', reqId: 's1', machine: 'desktop', cwd: '/home/user/code/demo', agent: 'codex' });
		expect(t.started).toEqual(['/home/user/code/demo']);
		expect(t.inbox.find((m) => m.t === 'term.started')).toMatchObject({ addr: 't9', lineId: 'hc:t9' });
	});

	it('still refuses another machine', async () => {
		const t = await setup();
		await t.send({ t: 'term.start', reqId: 's2', machine: 'laptop', cwd: '/home/user/code/demo', agent: 'codex' });
		expect(t.started).toEqual([]);
		expect(JSON.stringify(t.inbox)).toContain(WHY.remoteCodex);
	});
});
