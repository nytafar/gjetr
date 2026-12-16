// Where a Claude transcript is read from (plan samling, step 1.5): the plugin's own sources. A file on the
// host's machine is read from disk by the plugin's LocalTranscriptSource when the host has one (real.ts
// passes it); a file on another machine, through hc's `file.read` with `on: <machine>`, by the plugin's
// HcTranscriptSource (ADR-0008). Both open a long file near its end. Without a local source (the tests,
// `serve --fake`), the host's own machine is read through hc as well.
//
// What the hc source needs of its surroundings is adapted here: a requester that fails as the plugin's
// own HcError (it tells hc's "offset past the end" from a real failure by that class), the terminals in
// the plugin's shape (which file a terminal's session label names, and whether its agent works, pace the
// polling), and a signal when hc says a terminal's status moved.
import { stat } from 'node:fs/promises';
import type { HerdrState, HerdrTerminal } from '@gjetr-live/herdr';
import type { Clock } from '@gjetr-live/protocol';
import { HcError } from '@gjetr-live/plugin/hc';
import { HcTranscriptCache, HcTranscriptSource, type TranscriptSource } from '@gjetr-live/plugin/transcripts';

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
type HcTerminal = ReturnType<ConstructorParameters<typeof HcTranscriptSource>[1]['terminals']>[number];

export const FILE_READ_TIMEOUT_MS = 30_000;
/** How often a working agent's file is looked at, at the least (each look is a `file.read` on its machine; the plugin slows it for a long file). */
export const WORKING_POLL_MS = 1000;
/** The look of a file whose agent is at rest: status changes kick a read at once, this is only the net under them. */
export const IDLE_POLL_MS = 60_000;

export interface TranscriptSourcesOptions {
	request: Request;
	herdr: HerdrState;
	clock: Clock;
	/** Reads the host's own disk; left out, the host's machine is read through hc like any other. */
	local?: TranscriptSource;
}

export interface TranscriptSources {
	/** The source for a machine; null is the host's own. */
	for(machine: string | null): TranscriptSource;
	/** Whether a file is missing or has no line yet (a session before its first prompt). False when that cannot be told. */
	empty(machine: string | null, path: string): Promise<boolean>;
	/**
	 * Why a file cannot be read through hc right now (its machine is unreachable, the read timed out), or
	 * null. The plugin's tail takes such a failure as "look again later" and says nothing, since its own
	 * view shows the connection; here the session view is where it shows. `watch` is told when it changes.
	 */
	trouble(machine: string | null, path: string): { get(): string | null; watch(fn: () => void): () => void };
	close(): void;
}

const machineOf = (address: string): string | null => {
	const slash = address.indexOf('/');
	return slash > 0 ? address.slice(0, slash) : null;
};

function hcTerminal(t: HerdrTerminal): HcTerminal {
	return {
		address: t.address, name: t.name, argv: t.argv, cwd: t.cwd, state: t.state, labels: t.labels, foreground: null,
		status: t.status ? { ...t.status, app: t.status.app ?? '' } : null,
		reported: t.reported, turn: t.turn, title: t.title, parent: t.parent,
		...(t.statusMs !== null ? { statusMs: t.statusMs } : {}),
	} as HcTerminal;
}

export function createTranscriptSources(o: TranscriptSourcesOptions): TranscriptSources {
	const cache = new HcTranscriptCache();
	const sources = new Map<string, HcTranscriptSource>();
	const listeners = new Map<string, Set<(address: string | null, type: string) => void>>();
	const unwatch = o.herdr.watch((c) => {
		for (const [key, set] of listeners) {
			if (c.reset) {
				for (const l of [...set]) l(null, 'snapshot');
				continue;
			}
			for (const addr of c.terms) if ((machineOf(addr) ?? '') === key) for (const l of [...set]) l(addr, 'status');
		}
	});
	/** The last read of each file that got no answer, by machine and path, and who shows it. */
	const troubles = new Map<string, string>();
	const watchers = new Map<string, Set<() => void>>();
	const troubled = (key: string, why: string | null): void => {
		if ((troubles.get(key) ?? null) === why) return;
		if (why === null) troubles.delete(key);
		else troubles.set(key, why);
		for (const fn of [...(watchers.get(key) ?? [])]) fn();
	};
	const timers = {
		set: (callback: () => void, ms: number) => o.clock.after(ms, callback) as unknown,
		clear: (handle: unknown) => {
			if (typeof handle === 'function') (handle as () => void)();
		},
	};

	function hcSource(machine: string | null): HcTranscriptSource {
		const key = machine ?? '';
		let s = sources.get(key);
		if (s) return s;
		const reader = {
			request: async <T>(method: string, params: unknown): Promise<T> => {
				const where = `${key}\n${String((params as { path?: unknown }).path)}`;
				try {
					const answer = await o.request<T>(method, { ...(params as Record<string, unknown>), ...(machine ? { on: machine } : {}) }, { timeoutMs: FILE_READ_TIMEOUT_MS });
					troubled(where, null);
					return answer;
				} catch (e) {
					// The file answered in its way (not there yet, nothing past its end): no trouble with the reading.
					const refused = (e as { kind?: unknown } | null)?.kind;
					troubled(where, refused === 'not_found' || refused === 'invalid_params' ? null : e instanceof Error ? e.message : String(e));
					// hc's own refusal (it carries a kind) is the plugin's HcError; a timeout or a lost connection is
					// not an answer, and stays what it was so the tail looks again later.
					const kind = (e as { kind?: unknown } | null)?.kind;
					if (typeof kind !== 'string') throw e;
					throw new HcError(method, { message: e instanceof Error ? e.message : String(e), data: { kind } });
				}
			},
		};
		const scope = {
			terminals: () => o.herdr.terminals().filter((t) => (machineOf(t.address) ?? '') === key).map(hcTerminal),
			onIngested: (listener: (address: string | null, type: string) => void) => {
				let set = listeners.get(key);
				if (!set) listeners.set(key, (set = new Set()));
				set.add(listener);
				return () => void set.delete(listener);
			},
		};
		s = new HcTranscriptSource(reader, scope, { timers: timers as never, now: () => o.clock.now(), workingPollMs: WORKING_POLL_MS, idlePollMs: IDLE_POLL_MS, cache, cacheKey: key });
		sources.set(key, s);
		return s;
	}

	return {
		for: (machine) => (machine === null && o.local ? o.local : hcSource(machine)),
		empty: async (machine, path) => {
			if (machine === null && o.local) return stat(path).then((st) => st.size === 0, (e: { code?: string }) => e.code === 'ENOENT');
			try {
				const first = await o.request<{ lines?: number }>('file.read', { path, offset: 1, limit: 1, ...(machine ? { on: machine } : {}) }, { timeoutMs: FILE_READ_TIMEOUT_MS });
				return first.lines === 0;
			} catch (e) {
				return (e as { kind?: string } | null)?.kind === 'not_found' || /not[_ ]found|no such file|ENOENT/i.test(e instanceof Error ? e.message : String(e));
			}
		},
		trouble: (machine, path) => {
			const where = `${machine ?? ''}\n${path}`;
			return {
				get: () => (machine === null && o.local ? null : (troubles.get(where) ?? null)),
				watch: (fn) => {
					let set = watchers.get(where);
					if (!set) watchers.set(where, (set = new Set()));
					set.add(fn);
					return () => void set.delete(fn);
				},
			};
		},
		close: () => unwatch(),
	};
}
