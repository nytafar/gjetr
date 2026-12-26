// The herdr client's features (design 04, 4.1-4.4) behind the engine's Features port: one
// workspace feed and one seen writer for the host, one terminal relay per link. With a session
// feature (design 05) every other message goes to that, and the workspace carries its Term fields;
// without one such a message is refused (`feature-off`).
import type { Clock } from '@gjetr/protocol';
import { HcError } from '@gjetr/hc';
import type { FeatureLink, FeatureMessage, Features, FeatureSession } from '@gjetr/engine';
import type { HerdrTerminal } from '@gjetr/herdr';
import type { HerdrHub } from './hub.ts';
import { seenWriter, UnknownTerminal } from './seenWriter.ts';
import { termRelay } from './termRelay.ts';
import { defaultExtras, workspaceFeed, type TermExtras } from './workspaceFeed.ts';

type HostBody = Parameters<FeatureLink['send']>[0];

/** The session view and agent control (design 05) as the front sees it: the real SessionService, or the fake host's replay. */
export interface SessionFeature {
	/** Term.session, sessionWhy and request for the workspace. */
	extras(t: HerdrTerminal): TermExtras;
	/** Terminals the workspace leaves out. */
	hidden(t: HerdrTerminal): boolean;
	/** Called once with the feed's touch: the feature says when extras changed. */
	bind(touch: () => void): void;
	/** One per link. Sends host.settings first. */
	join(link: FeatureLink): Required<Omit<FeatureSession, 'binary'>>;
	close(): void;
}

/** The account an agent terminal runs on (design 10), as the workspace's `Term.account`. */
export interface TermAccounts {
	of(t: HerdrTerminal): string | undefined;
	/** Called once with the feed's touch: an answer of `of` appeared or changed. */
	bind(touch: () => void): void;
}

export function herdrFeatures(o: {
	hub: HerdrHub;
	clock: Clock;
	hostName: string;
	lineIdOf: (t: HerdrTerminal) => string | null;
	session?: SessionFeature;
	/** Design 10: `Term.account`, for the terminals it knows (the host's own agents). */
	accounts?: TermAccounts;
	log?: (level: 'info' | 'warn', msg: string) => void;
}): Features & { close(): void } {
	const base = o.session ? (t: HerdrTerminal) => o.session!.extras(t) : defaultExtras;
	const extras = o.accounts
		? (t: HerdrTerminal): TermExtras => {
				const account = o.accounts!.of(t);
				return account ? { ...base(t), account } : base(t);
			}
		: base;
	const feed = workspaceFeed({
		state: o.hub.state, clock: o.clock, hostName: o.hostName, lineIdOf: o.lineIdOf, extras,
		...(o.session ? { hidden: (t: HerdrTerminal) => o.session!.hidden(t) } : {}),
	});
	o.session?.bind(() => feed.touch());
	o.accounts?.bind(() => feed.touch());
	const seen = seenWriter({ state: o.hub.state, hc: o.hub.hc, ...(o.log ? { log: o.log } : {}) });
	return {
		open(link): FeatureSession {
			const who = {};
			const toLink = (b: HostBody) => link.send(b);
			const leave = feed.join(toLink);
			const relay = termRelay({ hc: o.hub.hc, send: toLink, sendBinary: (d) => link.sendBinary(d), ...(o.log ? { log: o.log } : {}) });
			const sessions = o.session?.join(link);
			return {
				message(m) {
					switch (m.t) {
						case 'workspace.sync':
							return feed.resend(toLink);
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
							return relay.attach(m);
						case 'term.detach':
							return relay.detach(m);
						default:
							if (sessions) return sessions.message(m);
							link.send({ t: 'error', code: 'feature-off', message: `${m.t} needs a feature this link did not turn on`, fatal: false, ...('reqId' in m ? { reqId: m.reqId } : {}) });
					}
				},
				binary(d) {
					relay.binary(d);
				},
				sub(sub, addr, epoch, rev) {
					if (!sessions) return link.end(sub, 'unsupported');
					sessions.sub(sub, addr, epoch, rev);
				},
				unsub(sub) {
					sessions?.unsub(sub);
				},
				close() {
					leave();
					relay.close();
					sessions?.close();
					seen.forget(who);
				},
			};
		},
		close() {
			feed.close();
			seen.close();
			o.session?.close();
		},
	};
}
