import { clientMessage, fakeClock, linkPair, type HostMessage } from '@gjetr-live/protocol';
import { combineFeatures, createLiveEngine, DEFAULT_POLICY } from '@gjetr-live/engine';
import { fakeTargets, fakeVoiceProvider, memoryLineStore } from '@gjetr-live/engine/testing';
import { describe, expect, it } from 'vitest';
import { createUsage, usageFeatures, type Identity } from '../src/index.ts';
import { advance, fakeSource, memoryStore, settle } from '../src/testing/index.ts';

const T0 = Date.parse('2026-12-15T12:00:00Z');
const A: Identity = { provider: 'claude', user: 'acc-a', org: 'org-1' };

/** A host with no hc: the engine's only features are usage, through combineFeatures with herdr null. */
function host() {
	const clock = fakeClock(T0);
	const source = fakeSource('claude', { sightings: [{ identity: A, provider: 'claude', label: 'work', windows: [{ id: '5h', usedPercent: 10, asOf: T0 }] }] });
	const usage = createUsage({ sources: [source.source], store: memoryStore(), clock, policy: { jitter: 0 } });
	const engine = createLiveEngine({
		voice: fakeVoiceProvider(), targets: fakeTargets(), store: memoryLineStore(), clock,
		config: { host: { id: 'h1', name: 'test-host', version: '0' }, prompts: { cos: 'c', session: 's' }, policy: DEFAULT_POLICY },
		features: combineFeatures([null, usageFeatures(usage)]),
	});
	async function connect(id: string, features?: string[]) {
		const { server, client } = linkPair();
		engine.attach(server, { id, kind: 'phone', name: id });
		const inbox: HostMessage[] = [];
		client.onMessage((m) => inbox.push(m));
		client.send(clientMessage({ t: 'hello', protocols: [1], app: { name: 'test', version: '0' }, ...(features ? { features } : {}) }));
		await advance(clock, 0);
		await new Promise((r) => setTimeout(r, 0));
		await settle();
		return { client, inbox, of: (t: string) => inbox.filter((m) => m.t === t) };
	}
	return { clock, usage, source, connect };
}

describe('usageFeatures', () => {
	it('sends the whole state right after the welcome to a link that turned usage on, and every change after', async () => {
		const h = host();
		await advance(h.clock, 2000);
		const d = await h.connect('phone-1', ['workspace', 'usage']);
		expect(d.inbox.map((m) => m.t)).toEqual(['welcome', 'usage']);
		expect(d.of('welcome')[0]).toMatchObject({ features: ['usage'] });
		const first = d.of('usage')[0] as Extract<HostMessage, { t: 'usage' }>;
		expect(first.accounts.map((a) => [a.label, a.windows[0]!.usedPercent])).toEqual([['work', 10]]);
		h.source.discovery = { sightings: [{ identity: A, provider: 'claude', label: 'work', windows: [{ id: '5h', usedPercent: 30, asOf: h.clock.now() }] }], offers: [] };
		await advance(h.clock, 31_000, 500);
		await new Promise((r) => setTimeout(r, 0));
		const last = d.of('usage').at(-1) as Extract<HostMessage, { t: 'usage' }>;
		expect(last.accounts[0]!.windows[0]!.usedPercent).toBe(30);
		await h.usage.close();
	});

	it('sends nothing to a link that did not ask, and stops when the link goes', async () => {
		const h = host();
		await advance(h.clock, 2000);
		const plain = await h.connect('phone-1', ['workspace']);
		expect(plain.inbox.map((m) => m.t)).toEqual(['welcome']);
		const d = await h.connect('phone-2', ['usage']);
		d.client.close();
		await settle();
		const before = d.inbox.length;
		h.source.discovery = { sightings: [{ identity: A, provider: 'claude', label: 'work', windows: [{ id: '5h', usedPercent: 50, asOf: h.clock.now() }] }], offers: [] };
		await advance(h.clock, 31_000, 500);
		expect(d.inbox.length).toBe(before);
		expect(plain.of('usage')).toEqual([]);
		await h.usage.close();
	});
});
