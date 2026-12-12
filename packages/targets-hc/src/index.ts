// hcSessionTargets: every live Claude Code or Codex terminal in herdr (hc) is a line you can call
// (design 02, 4.4, extra). A delegation pastes the request into the terminal when it is idle, waits
// for the turn, and answers with the agent's last message from its transcript; the screen is a
// marked low-fidelity fallback. Internal seam: HcCli (real adapter in ./node, fake in tests).
import type { Clock, LineActivity, LineInfo } from '@gjetr-live/protocol';
import { NotATerminal, type DelegationEvent, type DelegationRequest, type Targets } from '@gjetr-live/engine';

export interface HcTerminal {
	address: string;
	machine?: string | null;
	agent?: string | null;
	name?: string | null;
	cwd?: string;
	where?: string | null;
	state?: string;
	status?: string | null;
	turn?: number;
}
/** What this module reads from an `hc events` fact: hc's time of the last status change. */
export interface HcFacts {
	address: string;
	status_ms?: number | null;
}
export interface HcSendResult {
	started: boolean;
	status?: string;
	wait?: { status?: string; reason?: string; ended?: boolean };
}
/** The few hc commands this module uses. `addr` is `t7` or `machine/t7`. */
export interface HcCli {
	ls(): Promise<HcTerminal[]>;
	labels(addr: string): Promise<Record<string, string>>;
	send(addr: string, text: string, opts: { timeoutS: number }): Promise<HcSendResult>;
	wait(addr: string, opts: { timeoutS: number }): Promise<{ status?: string; reason?: string }>;
	/** `hc read <addr> --lines N`: the screen plus N lines of history above it. */
	screen(addr: string, lines: number): Promise<string>;
	readFile(machine: string | null, path: string): Promise<string>;
	interrupt(addr: string): Promise<void>;
	/**
	 * Follows `hc events`: `onFacts` per event with the terminals it carries (the first is all of
	 * them); `onEnd` once when the stream stops. Returns a stop function (no onEnd after it).
	 */
	events?(onFacts: (terminals: HcFacts[]) => void, onEnd: (reason: string) => void): () => void;
}

/** Without `hc events`: how often the lines are looked at again, and when events is tried again. */
export const POLL_MS = 5000;
export const EVENTS_RETRY_MS = 30_000;

export const AGENTS = new Set(['claude-code', 'claude', 'codex']);
const PREFIX = 'hc:';

export const lineIdOf = (t: HcTerminal) => `${PREFIX}${t.machine ? `${t.machine}/` : ''}${t.address}`;
export const addrOf = (lineId: string) => lineId.slice(PREFIX.length);
const machineOf = (addr: string) => (addr.includes('/') ? addr.split('/')[0]! : null);

/** hc's status → LineInfo.activity. `error` is news like a finished turn; unknown values are idle. */
export function activityOf(status: string | null | undefined): LineActivity {
	switch (status) {
		case 'working':
			return 'working';
		case 'done':
		case 'error':
			return 'done';
		case 'blocked':
			return 'waiting';
		default:
			return 'idle';
	}
}

// CSI, OSC (BEL or ST terminated), other two-byte escapes, and stray carriage returns.
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|\r(?=\n)/g;
export const stripAnsi = (s: string) => s.replace(ANSI, '');

/**
 * The agent's last message in a transcript: Claude Code (`type: assistant`, text blocks merged by
 * message id) or Codex rollout (`response_item` assistant `output_text`). Null when there is none.
 */
export function lastAssistantText(jsonl: string, after?: string): string | null {
	let lastId: string | null = null;
	let parts: string[] = [];
	for (const line of jsonl.split('\n')) {
		if (!line.trim()) continue;
		// With `after`: only answers that follow the line carrying our request count.
		if (after && line.includes(after)) {
			lastId = null;
			parts = [];
			continue;
		}
		let o: any;
		try {
			o = JSON.parse(line);
		} catch {
			continue;
		}
		if (o?.type === 'assistant' && Array.isArray(o.message?.content)) {
			const texts = o.message.content.filter((c: any) => c?.type === 'text' && typeof c.text === 'string').map((c: any) => c.text as string);
			if (!texts.length) continue;
			const id = String(o.message.id ?? '');
			if (id && id === lastId) parts.push(...texts);
			else {
				lastId = id;
				parts = texts;
			}
		} else if (o?.type === 'response_item' && o.payload?.type === 'message' && o.payload.role === 'assistant') {
			const texts = (o.payload.content ?? []).filter((c: any) => c?.type === 'output_text').map((c: any) => String(c.text ?? ''));
			if (texts.length) {
				lastId = null;
				parts = texts;
			}
		}
	}
	const text = parts.join('\n').trim();
	return text || null;
}

/** The request as pasted into the session. Rules from LiveBridge plugin/hooks/prompt.ts:26-48 (MIT). */
export function sessionPrompt(req: DelegationRequest): string {
	return [
		`Lasse sa via tale (transkribert, kan ha feil): «${req.text}»`,
		'Svaret ditt leses opp: start med én setning som konkluderer, og hold det kort. Før noe destruktivt eller utadrettet (slette, pushe, publisere, sende): spør i tekst først.',
	].join('\n');
}

export interface HcTargetsOptions {
	hc: HcCli;
	/** Seconds per wait round; the turn is followed for at most `maxRounds` rounds. */
	waitS?: number;
	maxRounds?: number;
	/** Claude writes its last message a moment after the turn ends: re-read for a few seconds. */
	clock?: Clock;
	/** This machine's name, for terminals hc lists without one (welcome.host.name). */
	machine?: string;
	log?: (level: 'info' | 'warn', msg: string) => void;
}

export function hcSessionTargets(opts: HcTargetsOptions): Targets & { owns(lineId: string): boolean } {
	const { hc } = opts;
	const waitS = opts.waitS ?? 300;
	const maxRounds = opts.maxRounds ?? 6;

	const sleep = (ms: number) => new Promise<void>((r) => (opts.clock ? opts.clock.after(ms, r) : r()));
	const nowIso = () => new Date(opts.clock ? opts.clock.now() : Date.now()).toISOString();

	/** hc's own time of each terminal's last status change (from `hc events`): survives our restarts. */
	const statusMs = new Map<string, number>();
	/** Per line: the last activity seen and when it changed. */
	const seen = new Map<string, { activity: LineActivity; at: string }>();
	/**
	 * Lines whose `hc send` came back blocked (a dialog or a question in the terminal). hc's own
	 * status may not say so, so the line is `waiting` until hc shows it moved on (status or turn
	 * changed since we first listed it blocked). `null`: not listed since it blocked.
	 */
	const blocked = new Map<string, { status: string | null; turn: number | null } | null>();
	const markBlocked = (addr: string) => blocked.set(`${PREFIX}${addr}`, null);

	function activityFor(id: string, t: HcTerminal): LineActivity {
		const status = t.status ?? null;
		const turn = t.turn ?? null;
		if (blocked.has(id)) {
			const at = blocked.get(id);
			if (at === null) blocked.set(id, { status, turn });
			else if (at && (at.status !== status || at.turn !== turn)) blocked.delete(id);
			if (blocked.has(id)) return 'waiting';
		}
		return activityOf(status);
	}

	async function answer(addr: string, marker: string): Promise<{ text: string; lowFidelity: boolean } | null> {
		try {
			for (let attempt = 0; attempt < (opts.clock ? 10 : 1); attempt++) {
				if (attempt) await sleep(500);
				const labels = await hc.labels(addr);
				const session = labels['obsidian-herdr.session'];
				const path = session ? (JSON.parse(session) as { transcript?: string }).transcript : undefined;
				if (!path) continue;
				const text = lastAssistantText(await hc.readFile(machineOf(addr), path), marker);
				if (text) return { text, lowFidelity: false };
			}
		} catch (e) {
			opts.log?.('warn', `transcript for ${addr}: ${String(e)}`);
		}
		const screen = (await hc.screen(addr, 40).catch(() => '')).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
		return screen.length ? { text: screen.slice(-15).join('\n'), lowFidelity: true } : null;
	}

	async function* run(addr: string, req: DelegationRequest): AsyncGenerator<DelegationEvent> {
		const sent = await hc.send(addr, sessionPrompt(req), { timeoutS: waitS });
		opts.log?.('info', `hc send ${addr}: ${JSON.stringify(sent)}`);
		if (!sent.started && sent.status === 'blocked') {
			markBlocked(addr);
			yield { type: 'result', text: 'Sesjonen venter på et valg fra deg i terminalen.', status: 'question', final: true };
			return;
		}
		if (!sent.started) {
			yield { type: 'failed', message: sent.status === 'working' ? 'Sesjonen er opptatt' : `Sesjonen tok ikke imot (${sent.status ?? 'ukjent'})` };
			return;
		}
		blocked.delete(`${PREFIX}${addr}`);
		yield { type: 'accepted' };
		let status = sent.wait?.status;
		for (let round = 1; status === 'working' && round < maxRounds; round++) {
			yield { type: 'progress', text: 'Sesjonen jobber fortsatt.' };
			status = (await hc.wait(addr, { timeoutS: waitS })).status;
		}
		if (status === 'working') {
			yield { type: 'result', text: 'Sesjonen jobber fortsatt; jeg sier fra senere hvis du spør igjen.', status: 'ok', final: true };
			return;
		}
		if (status === 'blocked') {
			markBlocked(addr);
			yield { type: 'result', text: 'Sesjonen venter på et valg fra deg i terminalen.', status: 'question', final: true };
			return;
		}
		const a = await answer(addr, JSON.stringify(req.text).slice(1, -1).slice(0, 60));
		if (!a) yield { type: 'result', text: 'Sesjonen er ferdig, men jeg fant ikke svaret.', status: 'ok', final: true };
		else yield { type: 'result', text: a.lowFidelity ? `Fra skjermen:\n---\n${a.text}` : a.text, status: 'ok', final: true };
	}

	return {
		owns: (lineId) => lineId.startsWith(PREFIX),
		async list(): Promise<LineInfo[]> {
			const ts = await hc.ls().catch(() => []);
			return ts
				.filter((t) => t.state === 'live' && t.agent && AGENTS.has(t.agent))
				.map((t): LineInfo => {
					const id = lineIdOf(t);
					const base = t.cwd?.split('/').filter(Boolean).at(-1) ?? t.address;
					const title = t.name ?? base;
					const subtitle = [t.machine, t.where ?? (t.name ? base : null)].filter(Boolean).join(' · ');
					const machine = t.machine ?? machineOf(t.address) ?? opts.machine;
					const activity = activityFor(id, t);
					const prev = seen.get(id);
					const hcMs = activity === 'waiting' ? undefined : statusMs.get(t.machine ? `${t.machine}/${t.address}` : t.address);
					const changedAt = hcMs !== undefined ? new Date(hcMs).toISOString() : prev && prev.activity === activity ? prev.at : nowIso();
					seen.set(id, { activity, at: changedAt });
					return {
						id, kind: 'session', title, ...(subtitle ? { subtitle } : {}),
						state: t.status === 'working' ? 'working' : 'idle', unheard: 0,
						...(machine ? { machine } : {}), activity, ...(t.agent ? { agent: t.agent } : {}),
						...(t.where ? { where: t.where } : {}), ...(t.cwd ? { cwd: t.cwd } : {}), changedAt,
					};
				});
		},
		delegate(lineId, req) {
			const addr = addrOf(lineId);
			return (async function* () {
				try {
					yield* run(addr, req);
				} catch (e) {
					yield { type: 'failed', message: e instanceof Error ? e.message : String(e) } as DelegationEvent;
				}
			})();
		},
		watch(onChange) {
			let stopped = false;
			let stopEvents: (() => void) | null = null;
			let cancelTimer: (() => void) | null = null;
			const clock = opts.clock;
			const poll = (since: number) => {
				if (!clock) return;
				cancelTimer = clock.after(POLL_MS, () => {
					if (stopped) return;
					onChange();
					if (hc.events && clock.now() - since >= EVENTS_RETRY_MS) follow();
					else poll(since);
				});
			};
			const follow = () => {
				if (!hc.events) return poll(clock?.now() ?? 0);
				stopEvents = hc.events(
					(facts) => {
						if (stopped) return;
						for (const f of facts) if (typeof f.status_ms === 'number') statusMs.set(f.address, f.status_ms);
						onChange();
					},
					(reason) => {
						if (stopped) return;
						stopEvents = null;
						opts.log?.('warn', `hc events stopped (${reason}); polling hc ls every ${POLL_MS / 1000} s`);
						poll(clock?.now() ?? 0);
					},
				);
			};
			follow();
			return () => {
				stopped = true;
				stopEvents?.();
				cancelTimer?.();
			};
		},
		async read(lineId, lines) {
			if (!lineId.startsWith(PREFIX)) throw new NotATerminal(lineId);
			return stripAnsi(await hc.screen(addrOf(lineId), lines));
		},
		async cancel(lineId) {
			await hc.interrupt(addrOf(lineId)).catch(() => {});
		},
	};
}
