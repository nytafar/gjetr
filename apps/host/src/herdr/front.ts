// The herdr client's features (design 04, 4.1-4.4) behind the engine's Features port: one
// workspace feed and one seen writer for the host, one terminal relay per link.
import type { Clock } from '@gjetr-live/protocol';
import { HcError } from '@gjetr-live/hc';
import type { Features, FeatureSession } from '@gjetr-live/engine';
import type { HerdrTerminal } from '@gjetr-live/herdr';
import type { HerdrHub } from './hub.ts';
import { seenWriter, UnknownTerminal } from './seenWriter.ts';
import { termRelay, type TermRelay } from './termRelay.ts';
import { workspaceFeed } from './workspaceFeed.ts';

export const PHASE1_FEATURES = ['workspace', 'term'] as const;

export function herdrFeatures(o: {
	hub: HerdrHub;
	clock: Clock;
	hostName: string;
	lineIdOf: (t: HerdrTerminal) => string | null;
	log?: (level: 'info' | 'warn', msg: string) => void;
}): Features & { close(): void } {
	const feed = workspaceFeed({ state: o.hub.state, clock: o.clock, hostName: o.hostName, lineIdOf: o.lineIdOf });
	const seen = seenWriter({ state: o.hub.state, hc: o.hub.hc, ...(o.log ? { log: o.log } : {}) });
	return {
		offered: () => PHASE1_FEATURES,
		open(link): FeatureSession {
			const who = {};
			const leave = link.features.has('workspace') ? feed.join((b) => link.send(b)) : null;
			const relay: TermRelay | null = link.features.has('term')
				? termRelay({ hc: o.hub.hc, send: (b) => link.send(b), sendBinary: (d) => link.sendBinary(d), ...(o.log ? { log: o.log } : {}) })
				: null;
			const off = (t: string, reqId?: string) =>
				link.send({ t: 'error', code: 'feature-off', message: `${t} needs a feature this link did not turn on`, fatal: false, ...(reqId ? { reqId } : {}) });
			return {
				message(m) {
					switch (m.t) {
						case 'workspace.sync':
							return leave ? feed.resend((b) => link.send(b)) : off(m.t);
						case 'term.looking':
							return seen.looking(who, m.addr, m.looking);
						case 'term.mark':
							seen.mark(m.addr, { ...(m.unread ? { unread: true } : {}), ...(m.pinned !== undefined ? { pinned: m.pinned } : {}) }).then(
								() => link.send({ t: 'ack', reqId: m.reqId }),
								(e: unknown) => link.send({
									t: 'error', reqId: m.reqId, fatal: false, message: e instanceof Error ? e.message : String(e),
									code: e instanceof UnknownTerminal || (e instanceof HcError && e.kind === 'not_found') ? 'unknown-terminal' : 'unavailable',
								}),
							);
							return;
						case 'term.attach':
							return relay ? relay.attach(m) : off(m.t, m.reqId);
						case 'term.detach':
							return relay ? relay.detach(m) : off(m.t);
					}
				},
				binary(d) {
					relay?.binary(d);
				},
				close() {
					leave?.();
					relay?.close();
					seen.forget(who);
				},
			};
		},
		close() {
			feed.close();
			seen.close();
		},
	};
}
