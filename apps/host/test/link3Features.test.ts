// link3.ts puts the engine and the host's features side by side on one protocol 3 link (design 11): the engine
// is told of `park` alone, the features open once the engine's welcome goes out, and a feature message reaches
// the features and never the engine. The engine here is a recorder, and so are the features, but for the host that
// has no hc.
import { describe, expect, it } from 'vitest';
import { fakeClock, type ClientMessage, type HostMessage, type LinkCore } from '@gjetr/protocol';
import { combineFeatures, type Features, type FeatureLink, type FeatureMessage } from '@gjetr/engine';
import { lineIdOf } from '@gjetr/targets-hc';
import type { Header } from '@gjetr/protocol/v3';
import type { ServerLink3 } from '@gjetr/transport/ws-host';
import { usageFeatures } from '@gjetr/usage';
import { fakeWorkspaceCore } from '../src/fake.ts';
import { herdrFeatures } from '../src/herdr/front.ts';
import { startHerdr } from '../src/herdr/hub.ts';
import { serveLink3 } from '../src/v3/link3.ts';

const enc = new TextEncoder();

/** A link to a host with `served`; recorders of what reaches them when left out. */
function setup(caps: string[], served?: Features) {
	const sent: Array<{ t: string; header: Header; body: unknown }> = [];
	let handler: Parameters<ServerLink3['on']>[0] | null = null;
	const link: ServerLink3 = {
		hello: { token: 'x', device: { kind: 'phone', name: 'p1' }, app: { name: 't', version: '0' }, caps },
		device: { id: 'p1', kind: 'phone', name: 'p1' },
		send: (header, body) => void sent.push({ t: header.t, header, body }),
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
	const recorders: Features = {
		open(l) {
			opened.push(l);
			return { message: (m) => void toFeatures.push(m), binary() {}, close() {} };
		},
	};
	serveLink3(link, { engine, features: served ?? recorders, clock: fakeClock(0), log: () => {} });
	const control = (t: string, body: unknown, header: Partial<Header> = {}) => handler!.control({ t, ...header } as never, enc.encode(JSON.stringify(body)));
	const welcome = () => core!.send({ v: 1, t: 'welcome', protocol: 1, features: ['park'] } as never);
	/** What was sent under a header that has these. */
	const under = (h: Partial<Header>) => sent.filter((m) => Object.entries(h).every(([k, v]) => m.header[k] === v)).map((m) => ({ code: m.header.code, body: m.body }));
	return { sent, toEngine, opened, toFeatures, control, welcome, under, end: () => handler!.ended('client-close') };
}

describe('link3: the engine and the features side by side', () => {
	it('tells the engine of park alone, opens the features after the welcome, and routes by message', () => {
		const l = setup(['calls', 'term', 'usage', 'park', 'subs']);
		expect(l.toEngine).toEqual([{ v: 1, t: 'hello', protocols: [1], app: { name: 't', version: '0' }, features: ['park'] }]);
		expect(l.opened).toEqual([]);
		l.welcome();
		expect(l.opened.map((o) => o.device.id)).toEqual(['p1']);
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

describe('link3: a host without hc', () => {
	const CAPS = ['calls', 'alerts', 'subs', 'term', 'usage', 'park'];
	const ask = (l: ReturnType<typeof setup>) => {
		l.welcome();
		l.control('req', { t: 'term.mark', addr: 't1', pinned: true }, { rid: 'mark' });
		l.control('req', { t: 'session.interrupt', sessionKey: 'k' }, { rid: 'stop' });
		l.control('req', { t: 'session.readMarkdown', sessionKey: 'k', reference: 'a.md' }, { rid: 'md' });
		l.control('req', { t: 'agent.screen', addr: 't1' }, { rid: 'screen' });
		l.control('term.decide', { reqId: 'd1', addr: 't1', requestId: 'q', decision: 'approve' });
		l.control('ui.focus', { rev: 1, view: 'workspace' });
		['workspace', 'alerts'].forEach((kind, i) => l.control('sub', { kind }, { sub: i + 1 }));
		l.control('sub', { kind: 'session', addr: 't1' }, { sub: 3 });
	};
	const rep = (l: ReturnType<typeof setup>, rid: string) => l.under({ t: 'rep', rid }).map((m) => [m.code, m.body]);

	// As a real host is without hc: usage and the theme are there, the herdr client is not (real.ts).
	it('leaves the requests of the herdr client unanswered, and ends the subscriptions', () => {
		const l = setup(CAPS, combineFeatures([null, usageFeatures({ watch: () => () => {} })]));
		ask(l);
		expect(l.under({ t: 'rep' })).toEqual([]);
		expect(l.under({ t: 'error' })).toEqual([]);
		expect([1, 2, 3].map((sub) => l.under({ t: 'sub.end', sub }).map((m) => m.code))).toEqual([['unsupported'], ['unsupported'], ['unsupported']]);
	});
});
