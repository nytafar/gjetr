// The sessions the host holds: the one place that finds the session a terminal shows, opens its source, follows
// the agent to its next session (a /clear, a draft's first turn, CoS's new thread), and lets a session go when
// nobody needs it.
//
// There are three ways to have one. A link follows it (`follower`): it gets the session whole, then what changes,
// and moves on with the agent. A call uses it (`use`, `ask`): it is open for as long as the call takes. The prompt
// queue stays by an agent (`stay`), whatever session it is in. A caller never says that it is done.
//
// What a caller must know: the agent may move to its next session while a call waits, and the one it left is then
// closed. `now` is the session it is in; what a closed one had read can still be asked of it.
//
// A session nobody follows closes 30 s after a use of it ends, or 5 minutes after when its agent waits on an answer
// (its card stays there to answer). Uses are not counted: the first of two to end begins the time under the other,
// and a new use calls it off.
import type { FeatureLink } from '@gjetr/engine';
import type { HerdrState, HerdrTerminal } from '@gjetr/herdr';
import type { Clock } from '@gjetr/protocol';
import { MAX_SESSION_SUBS, type SubEndCode, type Turn3 } from '@gjetr/protocol/v3';
import type { AppServer, CosThreadSource } from '@gjetr/codex';
import type { TranscriptSource } from '@gjetr/plugin/transcripts';
import type { OwnRequest } from '../herdr/ownRequest.ts';
import { ClaudeAgent, CodexAgent, type AgentConversation } from './agent.ts';
import { claudeCommands } from './commands.ts';
import { endOfFile } from './files.ts';
import { readBindings, type ManagedBinding } from './managed.ts';
import { createTranscriptSources } from './sources.ts';
import { queueAgent, resolveTarget, WHY, type Source, type Target } from './target.ts';
import { Track3, type View3 } from './track3.ts';
import type { OpenTiming } from './transcript.ts';

const PATCH_EVERY_MS = 150;
export const LINGER_MS = 30_000;
const LINGER_BLOCKED_MS = 5 * 60_000;
/** How long a link or a call waits for a cold session's source to load. */
export const READY_MS = 8_000;
/** How long after Claude first reports the session hook may still be about to say which session it is in. */
export const HOOK_MS = 5_000;
/** How long a Claude that has reported nothing yet is waited for. */
export const STARTING_MS = 30_000;
/** A snapshot's size at the most, and its turns when nobody asked for a number (a rotation, a transcript read whole after its tail). */
export const SNAPSHOT_BYTES = 192 * 1024;
const SNAPSHOT_TURNS = 20;
/** The most reads of a source for one page of earlier turns. */
const MORE_PAGES = 4;

/** One session of an agent. Its key never changes: an agent's next session is another one. */
export interface Session {
	readonly key: string;
	/** Where it is read and driven now: the terminal may be another than the one it was opened at. */
	readonly target: Source;
	/** Null for a managed Codex nothing was said to yet. */
	readonly conv: AgentConversation | null;
	/** The session its agent is in now: this one, or the one it has moved to while a call waited. */
	readonly now: Session;
	/** A link follows it. */
	readonly followed: boolean;
}

/** Where sessions are found and read. */
export interface SessionSources {
	herdr: HerdrState;
	request: <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
	clock: Clock;
	connectCodex: (sock: string) => Promise<AppServer>;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/** Logs one line per cold open of a transcript: how long its tail and the whole file took (GJETR_DEBUG). */
	trace?: boolean;
	/** Terminals the session view may open at all (default: every one). The real check narrows it to its temp folders. */
	allow?: (t: HerdrTerminal) => boolean;
	/** CoS's thread, for the session view on the CoS line (a subscription to its lineId). */
	cos?: CosThreadSource;
	/**
	 * The fused CoS (design 09, ADR-0002): its managed Codex binding with its thread, when the CoS
	 * line runs on one now. The CoS line's session view is then that session, writable like any.
	 */
	cosSession?: () => ManagedBinding | null;
	/**
	 * Reads Claude transcripts on the host's own disk (the plugin's LocalTranscriptSource). Left out, the
	 * host's machine is read through hc `file.read` like any other.
	 */
	localTranscripts?: TranscriptSource;
	/** A terminal's screen with its styles, as `terminal.read` has none. Left out, any text in Claude's input counts as a draft. */
	styledScreen?: (addr: string) => Promise<string>;
	/** A `terminal.send` on a connection of its own, which can be called off (../herdr/ownRequest.ts). */
	sendCommand?: (params: Record<string, unknown>) => OwnRequest;
}

/** Turns before one: `from` is where they begin among the turns held now. `found` is false when no turn has that id any more, and there are none. */
export interface TurnPage {
	found: boolean;
	turns: Turn3[];
	from: number;
	earlier: number | 'unknown';
}

/** The turns held, oldest first; none for a managed Codex nothing was said to yet. */
export const turnsOf = (s: Session): Turn3[] => s.conv?.turns() ?? [];

/** How many turns come before the one at `index` among those held. */
export function earlierOf(s: Session, index: number): number | 'unknown' {
	const earlier = s.conv?.earlier ?? 0;
	return earlier === 'unknown' ? earlier : earlier + index;
}

/** What the sessions ask of the rest of the host. */
export interface SessionHooks {
	/** The session as its followers are shown it. */
	view(s: Session): View3;
	/** What was read of `s` may have changed, and its followers have not been shown it yet. */
	read(s: Session): void;
	/** The agent leaves `s`, which closes. `next` opens the session it is in now, for what must go along there, also with no followers. */
	moves(s: Session, next: () => Session): void;
	/** Something of `s` changed, and its followers have it. */
	changed(s: Session): void;
}

/** One link's sessions, each followed under a subscription (design 11, 4.2). */
export interface Follower {
	/**
	 * Follows the session on `addr`: whole first (once its source is read, or READY_MS at the latest), then patches.
	 * A Claude just started has no session until its hook says so: it is waited for, and only then said to have none.
	 * One that `epoch` and `rev` say is held already is not sent. Followed until `unfollow`, or the subscription's end.
	 */
	follow(sub: number, addr: string, epoch?: string, rev?: number): void;
	unfollow(sub: number): void;
	/** The session this link follows by that key now. */
	session(key: string): Session | null;
	close(): void;
}

export interface HeldSessions {
	/** The session a terminal shows, or why it shows none. */
	targetOf(t: HerdrTerminal): Target;
	/** The session an agent is in now (`queueAgent`); null when it is not running. */
	targetOfAgent(agent: string): Source | null;
	/** A managed Codex's server terminal whose session its TUI's terminal shows. */
	hidden(t: HerdrTerminal): boolean;
	/** The session if it is held now; nothing is opened. */
	at(tg: Target | null): Session | undefined;
	all(): Iterable<Session>;
	/** Whether `s` is still held: not when its agent has moved on or it was let go. */
	holds(s: Session): boolean;
	/** Uses the session at `tg`, opened if it is not, for as long as `fn` takes. After a wait, `s.now` is the one its agent is in. */
	use<T>(tg: Source, fn: (s: Session) => T | Promise<T>): Promise<T>;
	/**
	 * Asks the session at `tg` one thing, once its source is read. The answer is of the session it was asked of, also
	 * when the agent has moved on meanwhile. `cold`: it had not been read before.
	 */
	ask<T>(tg: Source, fn: (s: Session, cold: boolean) => T): Promise<T>;
	/** Waits (READY_MS at the most) until the source of a session in use is read, and a moment more for a replayed request. */
	ready(s: Session): Promise<void>;
	/**
	 * The `want` turns before the turn `before`, read in when they are not held. 'gone': the session was let go, or
	 * `alive` said nobody waits any more.
	 */
	page(s: Session, before: string, want: number, alive: () => boolean): Promise<TurnPage | 'gone' | 'no-conversation'>;
	/** Keeps an agent's session open, and its next one, until the function returned is called. `changed`: it or its agent's status may have. */
	stay(agent: string, changed: () => void): () => void;
	follower(link: Pick<FeatureLink, 'sub' | 'end'>): Follower;
	/** Something of `s` changed: its followers hear of it soon. */
	schedule(s: Session): void;
	close(): void;
}

/** A link with its subscriptions, by session key. */
interface LinkSubs {
	link: Pick<FeatureLink, 'sub' | 'end'>;
	subs: Map<string, number>;
}

interface Held extends Session {
	target: Source;
	conv: AgentConversation | null;
	readonly now: Held;
	readonly links: Set<LinkSubs>;
	/** What its links were last sent, with the epoch and rev they hold (design 11). */
	readonly track3: Track3;
	/** The next patch. */
	timer: (() => void) | null;
	/** The close, once nobody needs it. */
	linger: (() => void) | null;
	/** Who waits for its source to load or fail, called then or when it is dropped. */
	loadWaiters: Set<() => void>;
	/** The session its agent moved to as this one was dropped. */
	movedTo?: Held;
}

export function createHeldSessions(d: SessionSources, hooks: SessionHooks): HeldSessions {
	const log = d.log ?? (() => {});
	const transcripts = createTranscriptSources({ request: d.request, herdr: d.herdr, clock: d.clock, ...(d.localTranscripts ? { local: d.localTranscripts } : {}) });
	const sessions = new Map<string, Held>();
	/** Agents somebody stays by, and who. */
	const stays = new Map<string, () => void>();
	let bindings = readBindings(d.herdr.terminals());

	// ---------- finding ----------

	const targetOf = (t: HerdrTerminal): Target => (!d.allow || d.allow(t) ? resolveTarget(t, bindings) : { via: 'none' });

	function targetOfAgent(agent: string): Source | null {
		const b = agent.startsWith('codex:') ? bindings.get(agent.slice(6)) : undefined;
		const addr = agent.startsWith('codex:') ? (b ? (b.tui ?? b.server) : null) : agent;
		const t = addr ? d.herdr.terminal(addr) : undefined;
		if (!t || t.state !== 'live') return null;
		const tg = targetOf(t);
		return tg.via !== 'none' && queueAgent(tg) === agent ? tg : null;
	}

	/** The CoS line's session view, or why there is none. */
	function cosTarget(): Target {
		const fused = d.cosSession?.();
		if (fused?.thread) return { via: 'thread', key: `codex:${fused.bindingId}:${fused.thread}`, addr: fused.tui ?? fused.server, binding: fused };
		const id = d.cos?.threadId();
		if (!d.cos || !id) return { via: 'none', why: WHY.cosNoThread, agent: 'codex' };
		return { via: 'cos', key: `cos:${id}`, addr: d.cos.lineId, threadId: id };
	}

	// ---------- opening and letting go ----------

	/** The session at `tg`, opened if it is not. A close that was coming is called off. */
	function keep(tg: Source): Held {
		const s = open(tg);
		s.linger?.();
		s.linger = null;
		return s;
	}

	function open(tg: Source): Held {
		const known = sessions.get(tg.key);
		if (known) {
			known.target = tg;
			return known;
		}
		const s: Held = {
			key: tg.key, target: tg, conv: null,
			links: new Set(), timer: null, linger: null, track3: new Track3(), loadWaiters: new Set(),
			get now() {
				return this.movedTo?.now ?? this;
			},
			get followed() {
				return this.links.size > 0;
			},
		};
		sessions.set(s.key, s);
		s.conv = converse(s, tg);
		return s;
	}

	function converse(s: Held, tg: Source): AgentConversation | null {
		const changed = (c: { type: string }): void => {
			// Who waits for the source hears of it once the conversation has said all it says now.
			if (s.loadWaiters.size && s.conv && (s.conv.loaded || s.conv.problem)) queueMicrotask(() => settled(s));
			if (c.type !== 'replaced') return schedule(s);
			hooks.read(s);
			// Every link gets the whole session again, at the next rev.
			s.track3.dirty();
			for (const l of s.links) whole(l, s);
			noted(s);
		};
		if (tg.via === 'transcript') {
			const { machine, path } = tg;
			return new ClaudeAgent({
				source: transcripts.for(machine), empty: () => transcripts.empty(machine, path), trouble: transcripts.trouble(machine, path), path, clock: d.clock, changed,
				terminal: () => d.herdr.terminal(s.target.addr), addr: () => s.target.addr, request: d.request,
				here: () => {
					const t = d.herdr.terminal(s.target.addr);
					const at: Target = t?.state === 'live' ? targetOf(t) : { via: 'none' };
					return at.via !== 'none' && at.key === s.key;
				},
				commands: claudeCommands(d.request, machine, path),
				output: (file) => endOfFile(d.request, machine, file),
				styledScreen: d.styledScreen, sendCommand: d.sendCommand,
				// One line per cold open, for the trace of how long a session takes to show.
				...(d.trace ? { opened: (t: OpenTiming) => log('info', `session.open ${s.key} on ${machine ?? 'this machine'}: tail ${t.tailMs} ms, ${t.settleMs === null ? 'whole in the tail' : `settle ${t.settleMs} ms`}, ${t.bytes} bytes, ${t.turns} turns (${t.held} held)`) } : {}),
			});
		}
		if (tg.via === 'thread') return new CodexAgent({ sock: tg.binding.sock, threadId: tg.binding.thread!, gen: tg.binding.gen, clock: d.clock, connect: d.connectCodex, changed, log, bindingId: tg.binding.bindingId });
		if (tg.via === 'draft' || !d.cos) return null;
		const cos = d.cos;
		const connect = async (): Promise<AppServer> => {
			const as = cos.appServer();
			if (!as || as.ended) throw new Error(WHY.cosDown);
			return as;
		};
		return new CodexAgent({ sock: '', threadId: tg.threadId, gen: 0, clock: d.clock, connect, changed, log });
	}

	/** Nobody may need it any more: it closes after a while, unless a link follows it, somebody stays, or it is used again. */
	function release(s: Held): void {
		if (sessions.get(s.key) !== s || s.links.size || s.linger || stays.has(queueAgent(s.target) ?? '')) return;
		const blocked = (): boolean => d.herdr.terminal(s.target.addr)?.status?.state === 'blocked';
		s.linger = d.clock.after(blocked() ? LINGER_BLOCKED_MS : LINGER_MS, () => {
			s.linger = null;
			if (s.links.size) return;
			if (blocked()) return release(s);
			drop(s);
		});
	}

	function drop(s: Held): void {
		settled(s);
		s.conv?.close();
		s.timer?.();
		s.linger?.();
		sessions.delete(s.key);
	}

	// ---------- a source that loads ----------

	/** Calls `fn` once `s`'s source has loaded or failed, or it is dropped, or after READY_MS at the latest. */
	function onLoaded(s: Held, fn: () => void): void {
		let cancel = (): void => {};
		const fire = (): void => {
			if (!s.loadWaiters.delete(fire)) return;
			cancel();
			fn();
		};
		s.loadWaiters.add(fire);
		cancel = d.clock.after(READY_MS, fire);
	}

	function settled(s: Held): void {
		for (const w of [...s.loadWaiters]) w();
	}

	async function ready(s: Held): Promise<void> {
		if (!s.conv || s.conv.loaded) return;
		await new Promise<void>((r) => onLoaded(s, r));
		// Codex replays a waiting request right after thread/resume answers.
		await new Promise((r) => d.clock.after(200, () => r(undefined)));
	}

	async function page(s: Held, before: string, want: number, alive: () => boolean): Promise<TurnPage | 'gone' | 'no-conversation'> {
		const conv = s.conv;
		if (!conv) return 'no-conversation';
		const gone = (): boolean => sessions.get(s.key) !== s;
		// A transcript opened on its tail is being read whole: `before` is found among the ids that read gives.
		if (conv.earlier === 'unknown') {
			await conv.settled();
			if (gone() || !alive()) return 'gone';
		}
		let all = turnsOf(s);
		let i = all.findIndex((t) => t.id === before);
		// The page reaches past the turns held (a page of the transcript: 100 turns, or 16 MiB, which a few long
		// turns fill; a page of a thread): one more is read, and another while that brought too few, a handful at the most.
		for (let n = 0; n < MORE_PAGES && i >= 0 && i < want && conv.hasEarlier; n++) {
			const held = all.length;
			const oldest = all[0]?.id;
			await conv.loadEarlier(want).catch(() => {});
			if (gone()) return 'gone';
			all = turnsOf(s);
			// The turns it brought in front are paged to, never patched, and the count before them goes with the page.
			// A turn the read brought at the end (the file grew meanwhile) is a change like any other.
			s.track3.sentAlready(all.slice(0, Math.max(0, all.findIndex((x) => x.id === oldest))));
			s.track3.earlierAlready(earlierOf(s, 0));
			schedule(s);
			if (!alive()) return 'gone';
			i = all.findIndex((t) => t.id === before);
			if (all.length <= held) break;
		}
		if (i < 0) {
			// The turn a tail began in the middle of, which the whole read gave its own id: the count is the newest snapshot's.
			const from = Track3.from(all, SNAPSHOT_TURNS, SNAPSHOT_BYTES);
			return { found: false, turns: [], from, earlier: earlierOf(s, from) };
		}
		const from = Math.max(0, i - Math.min(50, want));
		return { found: true, turns: all.slice(from, i), from, earlier: earlierOf(s, from) };
	}

	// ---------- the agent moves on ----------

	/**
	 * The agent has left `s`: for its next session `to`, where its links go, and what `hooks.moves` takes along, or
	 * for none (`why`, to the links). With neither the next one is not opened.
	 */
	function move(s: Held, to: Source | null, why: 'no-session' | 'exited' | 'switched'): void {
		let next: Held | undefined;
		if (to) {
			const open = (): Held => (next = keep(to));
			if (s.links.size) open();
			hooks.moves(s, open);
		}
		if (next) s.movedTo = next;
		for (const l of [...s.links]) {
			const sub = l.subs.get(s.key)!;
			l.subs.delete(s.key);
			s.links.delete(l);
			if (next) {
				next.links.add(l);
				next.conv?.shown?.(true);
				l.subs.set(next.key, sub);
				whole(l, next, s.key);
			} else l.link.end(sub, why);
		}
		drop(s);
		if (next) release(next);
	}

	// A new CoS thread (the old one could not be resumed).
	const unwatchCos = d.cos?.onThread(() => {
		const now = cosTarget();
		for (const s of [...sessions.values()]) {
			if (s.target.via !== 'cos' || (now.via === 'cos' && now.key === s.key)) continue;
			move(s, now.via === 'cos' ? now : null, 'switched');
		}
	});

	const unwatch = d.herdr.watch((c) => {
		bindings = readBindings(d.herdr.terminals());
		const touched = new Set(c.reset ? [...sessions.values()].map((s) => s.target.addr) : [...c.terms, ...c.removed]);
		for (const s of [...sessions.values()]) {
			if (s.target.via === 'cos') continue; // not a terminal: moves through cos.onThread
			const addrs = [s.target.addr, ...(s.target.via === 'transcript' ? [] : [s.target.binding.server, s.target.binding.tui ?? ''])];
			if (!c.reset && !addrs.some((a) => touched.has(a))) continue;
			const now = targetNow(s.target);
			if (now.via !== 'none' && now.key === s.key) {
				s.target = now;
				s.conv?.look();
				schedule(s);
				continue;
			}
			// The key changed: the same agent in its next session, or another agent; or the source is gone.
			const was = s.target.via;
			const next = (was === 'transcript' && now.via === 'transcript') || (was === 'draft' && now.via === 'thread') ? now : null;
			move(s, next, now.via !== 'none' ? 'switched' : d.herdr.terminal(s.target.addr)?.state === 'live' ? 'no-session' : 'exited');
		}
		// Blocked agents with a session view keep their source open for the notification (4.8).
		for (const addr of touched) {
			const t = d.herdr.terminal(addr);
			if (t?.status?.state !== 'blocked') continue;
			const tg = targetOf(t);
			if (tg.via === 'transcript' || tg.via === 'thread') {
				const s = open(tg);
				s.conv?.look();
				release(s);
			}
		}
		// Agents somebody stays by: their session is held (a rotated one, the new one), and the status is read again.
		for (const [agent, changed] of [...stays]) {
			stayWith(agent);
			changed();
		}
	});

	/** What a session's terminal, or its managed Codex, shows now. */
	function targetNow(was: Exclude<Source, { via: 'cos' }>): Target {
		if (was.via === 'transcript') {
			const t = d.herdr.terminal(was.addr);
			return t?.state === 'live' ? targetOf(t) : { via: 'none' };
		}
		const b = bindings.get(was.binding.bindingId);
		return b ? targetOf(d.herdr.terminal(b.tui ?? b.server)!) : { via: 'none' };
	}

	function stayWith(agent: string): void {
		const tg = targetOfAgent(agent);
		if (tg) keep(tg);
	}

	// ---------- what its followers are sent (design 11, 4.2) ----------

	/** The whole session to one link: a `sub.snap` at the session's rev. `replaces`: the session it moved from. */
	function whole(l: LinkSubs, s: Held, replaces?: string): void {
		const body = s.track3.snapshot(hooks.view(s), SNAPSHOT_TURNS, SNAPSHOT_BYTES, replaces);
		l.link.sub(l.subs.get(s.key)!, 'sub.snap', s.track3.epoch, s.track3.rev, body);
	}

	function schedule(s: Held): void {
		s.timer ??= d.clock.after(PATCH_EVERY_MS, () => flush(s));
		stirred(s);
	}

	function flush(s: Held): void {
		s.timer = null;
		hooks.read(s);
		if (!s.links.size) s.track3.dirty();
		else {
			const p = s.track3.patch(hooks.view(s));
			if (p) for (const l of s.links) l.link.sub(l.subs.get(s.key)!, 'sub.patch', s.track3.epoch, s.track3.rev, p);
		}
		noted(s);
	}

	function noted(s: Held): void {
		stirred(s);
		hooks.changed(s);
	}

	/** Who stays by its agent reads it again. */
	function stirred(s: Held): void {
		stays.get(queueAgent(s.target) ?? '')?.();
	}

	/**
	 * How much longer a Claude without a session may be about to say which it is in; 0 when it is not, and there is
	 * something wrong to tell. Its hook runs a moment after it starts, or after it is told to trust the folder:
	 * `up`, where that was seen here. `statusMs` is by its own machine's clock.
	 */
	function waitFor(t: HerdrTerminal, tg: Target, since: number, up?: number): number {
		if (tg.via !== 'none' || tg.agent !== 'claude-code' || (tg.why !== WHY.starting && tg.why !== WHY.noHook && tg.why !== WHY.stalePid)) return 0;
		if (!t.status) return Math.max(0, since + STARTING_MS - d.clock.now());
		if (t.status.state === 'blocked' && t.status.kind === 'trust') return Infinity;
		return Math.max(0, (up ?? Math.min(t.statusMs ?? since, since)) + HOOK_MS - d.clock.now());
	}

	function follower(link: Pick<FeatureLink, 'sub' | 'end'>): Follower {
		const me: LinkSubs = { link, subs: new Map() };
		/** Subscriptions on a Claude that has not said its session yet, and what calls each off. */
		const starting = new Map<number, () => void>();

		/** Follows `addr` once it has a session; ends when it has had its time (`waitFor`) or is gone. */
		function followLater(sub: number, addr: string, again: () => void): void {
			const since = d.clock.now();
			/** Whether it was still to come up at the last look, and when it had. */
			let down = false;
			let up: number | undefined;
			let cancel = (): void => {};
			const off = d.herdr.watch((c) => {
				if (c.reset || c.terms.includes(addr) || c.removed.includes(addr)) look();
			});
			const stop = (): void => {
				off();
				cancel();
				starting.delete(sub);
			};
			const look = (): void => {
				cancel();
				const t = d.herdr.terminal(addr);
				const tg: Target = t?.state === 'live' ? targetOf(t) : { via: 'none' };
				const isDown = !t?.status || (t.status.state === 'blocked' && t.status.kind === 'trust');
				if (down && !isDown) up = d.clock.now();
				down = isDown;
				const left = t && tg.via === 'none' ? waitFor(t, tg, since, up) : 0;
				if (left > 0) {
					if (left < Infinity) cancel = d.clock.after(left, look);
					return;
				}
				stop();
				if (t?.state === 'live') again();
				else link.end(sub, 'exited');
			};
			starting.set(sub, stop);
			look();
		}

		/** `waited`: since when, for one that comes back from `followLater`. */
		function follow(sub: number, addr: string, epoch?: string, rev?: number, waited = d.clock.now()): void {
			const no = (code: SubEndCode, message: string): void => link.end(sub, code, message.slice(0, 400));
			const isCos = (!!d.cos || !!d.cosSession) && addr === (d.cos?.lineId ?? 'cos');
			const t = isCos ? undefined : d.herdr.terminal(addr);
			if (!isCos && t?.state !== 'live') return no('unknown-terminal', `Could not find ${addr}.`);
			const tg = isCos ? cosTarget() : targetOf(t!);
			starting.get(sub)?.();
			if (tg.via === 'none') {
				if (t && waitFor(t, tg, waited) > 0) return followLater(sub, addr, () => follow(sub, addr, epoch, rev, waited));
				return no('no-session', tg.why ?? 'No session view for this terminal.');
			}
			if (!me.subs.has(tg.key) && me.subs.size >= MAX_SESSION_SUBS) return no('too-many', `At most ${MAX_SESSION_SUBS} open sessions per link.`);
			// One subscription per session and link: another for the same session takes its place.
			const had = me.subs.get(tg.key);
			if (had !== undefined && had !== sub) link.end(had, 'switched');
			me.subs.set(tg.key, sub);
			const s = keep(tg);
			const join = (): void => {
				if (s.timer) {
					// The others get what is pending first, so the joiner starts at the same rev.
					s.timer();
					flush(s);
				}
				s.links.add(me);
				s.conv?.shown?.(true);
				s.conv?.look();
				// A resumed subscription that holds this epoch and rev has it all: nothing goes.
				if (!s.track3.holds(epoch, rev)) whole(me, s);
			};
			if (!s.conv || s.conv.loaded || s.links.has(me)) return join();
			// A cold session still reading its source (a long transcript takes seconds): the snapshot waits for
			// it, up to READY_MS, so the view opens on its turns rather than on "no turns yet" until a patch
			// brings them. The link joins only then, so no patch reaches it before its snapshot.
			s.conv.look();
			const joinSoon = (): void => {
				if (!me.subs.has(s.key)) return; // closed meanwhile
				// Released by its last other viewer meanwhile: open it again.
				if (sessions.get(s.key) !== s) return follow(sub, addr, epoch, rev);
				join();
			};
			if (s.conv.problem) joinSoon();
			else onLoaded(s, joinSoon);
		}

		function leave(key: string): void {
			me.subs.delete(key);
			const s = sessions.get(key);
			if (!s) return;
			s.links.delete(me);
			if (!s.links.size) s.conv?.shown?.(false);
			release(s);
		}

		return {
			follow: (sub, addr, epoch, rev) => follow(sub, addr, epoch, rev),
			unfollow(sub) {
				starting.get(sub)?.();
				const key = [...me.subs].find(([, n]) => n === sub)?.[0];
				if (key !== undefined) leave(key);
			},
			session: (key) => (me.subs.has(key) ? (sessions.get(key) ?? null) : null),
			close() {
				for (const stop of [...starting.values()]) stop();
				for (const key of [...me.subs.keys()]) leave(key);
			},
		};
	}

	return {
		targetOf,
		targetOfAgent,
		hidden: (t) => t.labels['gjetr.codex.role'] === 'server' && !!bindings.get(t.labels['gjetr.codex'] ?? '')?.tui,
		at: (tg) => (tg && tg.via !== 'none' ? sessions.get(tg.key) : undefined),
		all: () => sessions.values(),
		holds: (s) => sessions.get(s.key) === s,
		async use(tg, fn) {
			const s = keep(tg);
			try {
				return await fn(s);
			} finally {
				release(s.now);
			}
		},
		async ask(tg, fn) {
			const s = keep(tg);
			const cold = !s.conv?.loaded;
			try {
				await ready(s);
				return fn(s, cold);
			} finally {
				// Not the next one: a question that ends does not begin the close of a session it was not asked of.
				release(s);
			}
		},
		ready,
		page,
		stay(agent, changed) {
			stays.set(agent, changed);
			stayWith(agent);
			return () => {
				stays.delete(agent);
				const tg = targetOfAgent(agent);
				const s = tg && sessions.get(tg.key);
				if (s) release(s);
			};
		},
		follower,
		schedule,
		close() {
			unwatch();
			transcripts.close();
			unwatchCos?.();
			for (const s of [...sessions.values()]) drop(s);
		},
	};
}
