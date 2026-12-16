// The fake host carries usage (design 10): `serve --fake`'s composition behind the real engine, on a fake clock.
import { clientMessage, fakeClock, linkPair, type HostMessage } from '@gjetr-live/protocol';
import { createLiveEngine, DEFAULT_POLICY } from '@gjetr-live/engine';
import { memoryLineStore } from '@gjetr-live/engine/testing';
import { describe, expect, it } from 'vitest';
import { FAKE_ACCOUNTS, fakeComposition } from '../src/fake.ts';

const settle = async () => {
	for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

describe('fake host: usage (design 10)', () => {
	it('sends the demo accounts to a link that asks, and puts the fake agents on them', async () => {
		const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
		const f = fakeComposition(clock, { hostName: 'fake' });
		const engine = createLiveEngine({
			voice: f.voice, targets: f.targets, features: f.features, store: memoryLineStore(), clock,
			config: { host: { id: 'h', name: 'fake', version: '0' }, prompts: { cos: 'C', session: 'S' }, policy: DEFAULT_POLICY },
		});
		for (let i = 0; i < 20; i++) {
			clock.advance(250);
			await settle();
		}
		const { server, client } = linkPair();
		engine.attach(server, { id: 'p1', kind: 'phone', name: 'p1' });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		client.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 't', version: '0' }, features: ['workspace', 'usage'] }));
		await settle();
		const of = <T extends HostMessage['t']>(t: T) => inbox.filter((m): m is Extract<HostMessage, { t: T }> => m.t === t);
		expect(of('welcome')[0]!.features).toEqual(['workspace', 'usage']);
		const usage = of('usage').at(-1)!;
		expect(usage.accounts.map((a) => `${a.provider} ${a.label} ${a.state}`)).toEqual([
			'claude private ok', 'claude work ok', 'claude spare blocked', 'codex private ok', 'codex work relogin',
		]);
		expect(usage.accounts.filter((a) => a.running > 0 || a.isDefault)).toHaveLength(3);
		const terms = of('workspace')[0]!.terms;
		const ids = new Set(usage.accounts.map((a) => a.id));
		expect(terms.find((t) => t.addr === 't1')!.account).toBe(FAKE_ACCOUNTS.t1);
		for (const t of terms) if (t.account) expect(ids.has(t.account)).toBe(true);
		expect(terms.find((t) => t.addr === 'mac/t3')!.account).toBeUndefined();
		await engine.shutdown();
		await f.close();
	});
});
