// The herdr client's features (design 04, 4.1-4.4) behind the engine's Features port: one
// workspace feed and one seen writer for the host, one terminal relay per link. With a session
// feature (design 05) the links that ask for `session`/`ui` get session.*, term.start/stop/decide,
// host.setting, claude.hook and ui.focus through it, and the workspace carries its Term fields.
import type { Clock } from '@gjetr/protocol';
import { HcError } from '@gjetr/hc';
import type { FeatureLink, FeatureMessage, Features, FeatureSession } from '@gjetr/engine';
import type { HerdrTerminal } from '@gjetr/herdr';
import type { HerdrHub } from './hub.ts';
import { seenWriter, UnknownTerminal } from './seenWriter.ts';
import { termRelay, type TermRelay } from './termRelay.ts';
import { defaultExtras, workspaceFeed, type TermExtras } from './workspaceFeed.ts';

export const PHASE1_FEATURES = ['workspace', 'term'] as const;
export const SESSION_FEATURES = ['session', 'ui', 'session-markdown'] as const;

/** Messages of the session feature; ui.focus belongs to `ui`. */
const SESSION_MESSAGES = new Set([
	'session.open', 'session.close', 'session.earlier', 'session.prompt', 'session.queue', 'session.answer', 'session.interrupt', 'session.setting',
	'session.complete', 'session.item', 'session.readMarkdown', 'session.readImage', 'term.decide', 'term.pending', 'term.answer', 'host.setting', 'term.start', 'term.stop', 'claude.hook',
	'agent.read', 'agent.screen', 'agent.send', 'agent.receipt',
]);

type HostBody = Parameters<FeatureLink['send']>[0];

/**
 * The workspace as a phase 1 client reads it: no `request`/`sessionWhy`, and `session` only as
 * `claude-code` (a phase 1 decoder knows no other format). Links that asked for `session` get it all.
 */
export function phaseOne(b: HostBody): HostBody {
	if ((b.t !== 'workspace' && b.t !== 'workspace.patch') || !b.terms) return b;
	return {
		...b,
		terms: b.terms.map(({ request: _request, sessionWhy: _why, session, ...rest }) => ({ ...rest, ...(session === 'claude-code' ? { session } : {}) })),
	};
}

/** The session view and agent control (design 05) as the front sees it: the real SessionService, or the fake host's replay. */
export interface SessionFeature {
	/** Term.session, sessionWhy and request for the workspace. */
	extras(t: HerdrTerminal): TermExtras;
	/** Terminals the workspace leaves out. */
	hidden(t: HerdrTerminal): boolean;
	/** Called once with the feed's touch: the feature says when extras changed. */
	bind(touch: () => void): void;
	/** One per link that turned on `session` or `ui`. Sends host.settings first when the link has `session`. */
	join(link: FeatureLink): { message(m: FeatureMessage): void; close(): void; sub?(sub: number, addr: string, epoch?: string, rev?: number): void; unsub?(sub: number): void };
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
	const offered = o.session ? [...PHASE1_FEATURES, ...SESSION_FEATURES] : [...PHASE1_FEATURES];
	return {
		offered: () => offered,
		open(link): FeatureSession {
			const who = {};
			const toLink = (b: HostBody) => link.send(link.features.has('session') ? b : phaseOne(b));
			const leave = link.features.has('workspace') ? feed.join(toLink) : null;
			const relay: TermRelay | null = link.features.has('term')
				? termRelay({ hc: o.hub.hc, send: (b) => link.send(b), sendBinary: (d) => link.sendBinary(d), ...(o.log ? { log: o.log } : {}) })
				: null;
			const sessions = o.session && (link.features.has('session') || link.features.has('ui')) ? o.session.join(link) : null;
			const off = (t: string, reqId?: string) =>
				link.send({ t: 'error', code: 'feature-off', message: `${t} needs a feature this link did not turn on`, fatal: false, ...(reqId ? { reqId } : {}) });
			return {
				message(m) {
					if (m.t === 'ui.focus') return link.features.has('ui') && sessions ? sessions.message(m) : off(m.t);
					if (m.t === 'session.readMarkdown' && !link.features.has('session-markdown')) return off(m.t, m.reqId);
					if (SESSION_MESSAGES.has(m.t)) return link.features.has('session') && sessions ? sessions.message(m) : off(m.t, 'reqId' in m ? m.reqId : undefined);
					switch (m.t) {
						case 'workspace.sync':
							return leave ? feed.resend(toLink) : off(m.t);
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
				sub(sub, addr, epoch, rev) {
					if (!link.v3) return;
					if (!sessions?.sub) return link.v3.end(sub, 'unsupported');
					sessions.sub(sub, addr, epoch, rev);
				},
				unsub(sub) {
					sessions?.unsub?.(sub);
				},
				close() {
					leave?.();
					relay?.close();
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
