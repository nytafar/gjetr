// link3.ts puts the engine and the host's features side by side on one protocol 3 link (design 11): the engine
// is told of `park` alone, the features open once the engine's welcome goes out, and a feature message reaches
// the features and never the engine. The engine and the features here are recorders.
import { describe, expect, it } from 'vitest';
import { fakeClock, type ClientMessage, type HostMessage, type LinkCore } from '@gjetr/protocol';
import type { Features, FeatureLink, FeatureMessage } from '@gjetr/engine';
import type { ServerLink3 } from '@gjetr/transport/ws-host';
import { serveLink3 } from '../src/v3/link3.ts';

const enc = new TextEncoder();

function setup(caps: string[]) {
	const sent: Array<{ t: string; body: unknown }> = [];
	let handler: Parameters<ServerLink3['on']>[0] | null = null;
	const link: ServerLink3 = {
		hello: { token: 'x', device: { kind: 'phone', name: 'p1' }, app: { name: 't', version: '0' }, caps },
		device: { id: 'p1', kind: 'phone', name: 'p1' },
		send: (header, body) => void sent.push({ t: String(header.t), body }),
		sendTerm: () => {},
		close: () => {},
		on: (h) => void (handler = h),
	};
	const toEngine: ClientMessage[] = [];
	let core: LinkCore<ClientMessage, HostMessage> | null = null;
	const engine = {
		attach(c: LinkCore<ClientMessage, HostMessage>) {
			core = c;
			c.onMessage((m) => toEngine.push(m));
		},
	};
	const opened: FeatureLink[] = [];
	const toFeatures: FeatureMessage[] = [];
	const features: Features = {
		offered: () => ['workspace', 'term', 'session', 'usage'],
		open(l) {
			opened.push(l);
			return { message: (m) => void toFeatures.push(m), binary() {}, close() {} };
		},
	};
	serveLink3(link, { engine, features, clock: fakeClock(0), log: () => {} });
	const control = (t: string, body: unknown) => handler!.control({ t } as never, enc.encode(JSON.stringify(body)));
	const welcome = () => core!.send({ v: 1, t: 'welcome', protocol: 1, features: ['park'] } as never);
	return { sent, toEngine, opened, toFeatures, control, welcome };
}

describe('link3: the engine and the features side by side', () => {
	it('tells the engine of park alone, opens the features with all they offer after the welcome, and routes by message', () => {
		const l = setup(['calls', 'term', 'usage', 'park', 'subs']);
		expect(l.toEngine).toEqual([{ v: 1, t: 'hello', protocols: [1], app: { name: 't', version: '0' }, features: ['park'] }]);
		expect(l.opened).toEqual([]);
		l.welcome();
		expect(l.opened.map((o) => [...o.features])).toEqual([['workspace', 'term', 'session', 'usage']]);
		expect(l.sent.find((s) => s.t === 'welcome')?.body).toMatchObject({ caps: ['calls', 'subs', 'term', 'usage', 'park'] });
		l.control('term.decide', { reqId: 'r1', addr: 't7', requestId: 'q1', decision: 'approve' });
		l.control('sync', {});
		expect(l.toFeatures.map((m) => m.t)).toEqual(['term.decide']);
		expect(l.toEngine.map((m) => m.t)).toEqual(['hello', 'sync']);
	});

	it('says nothing of park to the engine when the client did not ask for it', () => {
		const l = setup(['calls']);
		expect(l.toEngine[0]).not.toHaveProperty('features');
	});
});
