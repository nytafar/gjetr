// hcSessionTargets: every live Claude Code or Codex terminal in herdr (hc) is a line you can call
// (design 02, 4.4, extra). The lines come from HerdrState (design 04, 7): its terminals, and its
// attention rule as LineInfo.activity. A delegation pastes the request into the terminal when it
// is idle, waits for the turn, and answers with the agent's last message from its transcript; the
// screen is a marked low-fidelity fallback. Sending, waiting and reading stay on the hc CLI in
// phase 1 (HcCli: real adapter in ./node, fake in tests).
import type { Clock, LineActivity, LineInfo } from '@gjetr/protocol';
import { DEFAULT_PROMPT_VARS, NotATerminal, renderPrompt, type DelegationEvent, type DelegationRequest, type PromptVars, type Targets } from '@gjetr/engine';
import { agentOf, attentionOf, machineOf, type Attention, type HerdrState, type HerdrTerminal } from '@gjetr/herdr';

export interface HcSendResult {
	started: boolean;
	status?: string;
	wait?: { status?: string; reason?: string; ended?: boolean };
}
/** The hc commands this module still runs through the CLI. `addr` is `t7` or `machine/t7`. */
export interface HcCli {
	send(addr: string, text: string, opts: { timeoutS: number }): Promise<HcSendResult>;
	wait(addr: string, opts: { timeoutS: number }): Promise<{ status?: string; reason?: string }>;
	/** `hc read <addr> --lines N`: the screen plus N lines of history above it. */
	screen(addr: string, lines: number): Promise<string>;
	/** The newest lines of a file, to its end. */
	readTail(machine: string | null, path: string): Promise<string>;
	interrupt(addr: string): Promise<void>;
}

export const AGENTS = new Set(['claude-code', 'claude', 'codex']);
const PREFIX = 'hc:';
/** Gjetr Obsidian's label with the session's transcript path (its ADR-0006). */
export const LABEL_SESSION = 'obsidian-herdr.session';

/**
 * Labels the host sets on a managed Codex (apps/host/src/session/managed.ts): a server terminal
 * runs its app-server, a TUI terminal shows its thread once it has a turn.
 */
export const MANAGED = { id: 'gjetr.codex', role: 'gjetr.codex.role', server: 'gjetr.codex.server', name: 'gjetr.codex.name' } as const;

/**
 * The line of a terminal, or null: live Claude Code and Codex terminals can be called. A managed
 * Codex is one line for its whole life, its server's (design 09, ADR-0003): callable while it is
 * still empty, and the same line once its TUI exists. A TUI from before the server label keeps
 * its own line.
 */
export function lineIdOf(t: Pick<HerdrTerminal, 'address' | 'state' | 'status' | 'argv'> & { labels?: HerdrTerminal['labels'] }): string | null {
	if (t.state !== 'live') return null;
	const role = t.labels?.[MANAGED.role];
	if (role === 'server' && t.labels?.[MANAGED.id]) return `${PREFIX}${t.address}`;
	if (role === 'tui' && t.labels?.[MANAGED.server]) return `${PREFIX}${t.labels[MANAGED.server]}`;
	const agent = agentOf(t);
	return agent && AGENTS.has(agent) ? `${PREFIX}${t.address}` : null;
}
/**
 * The line a workspace terminal opens on the phone: a managed Codex's line belongs to its TUI once
 * there is one, so the phone opens the agent and not its app-server; before that, to the server.
 */
export function workspaceLineIdOf(state: Pick<HerdrState, 'terminals'>): (t: HerdrTerminal) => string | null {
	return (t) => {
		const id = t.labels[MANAGED.id];
		if (id && t.labels[MANAGED.role] === 'server' && state.terminals().some((x) => x.state === 'live' && x.labels[MANAGED.role] === 'tui' && x.labels[MANAGED.id] === id && x.labels[MANAGED.server])) return null;
		return lineIdOf(t);
	};
}

export const addrOf = (lineId: string) => lineId.slice(PREFIX.length);

/** HerdrState's attention as LineInfo.activity: blocked is `waiting`. */
export function activityOfAttention(a: Attention): LineActivity {
	return a === 'blocked' ? 'waiting' : a;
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

/**
 * The request as pasted into the session, when the host gives no template (prompts/session-handoff.md
 * says the same). Rules from LiveBridge plugin/hooks/prompt.ts:26-48 (MIT).
 */
export const DEFAULT_HANDOFF = [
	'{{User}} said by voice (transcribed, may contain errors): "{{text}}"',
	'Your answer is read aloud in {{language}}: start with one sentence that concludes, and keep it short.',
].join('\n');

/** The request as pasted into the session: the handoff template with the user, the language and the request's text. */
export function sessionPrompt(req: DelegationRequest, template = DEFAULT_HANDOFF, vars: PromptVars = DEFAULT_PROMPT_VARS): string {
	return renderPrompt(template, { ...vars, text: req.text });
}

export interface HcTargetsOptions {
	hc: HcCli;
	/** herdr as the host follows it: the terminals and their state. */
	state: HerdrState;
	/** Seconds per wait round; the turn is followed for at most `maxRounds` rounds. */
	waitS?: number;
	maxRounds?: number;
	/** Claude writes its last message a moment after the turn ends: re-read for a few seconds. */
	clock?: Clock;
	/** This machine's name, for its own terminals (welcome.host.name). */
	machine?: string;
	/** The handoff template (prompts/session-handoff.md); default DEFAULT_HANDOFF. */
	handoff?: string;
	/** Who the user is and the language to answer in, as the host's settings say now. */
	vars?: () => PromptVars;
	log?: (level: 'info' | 'warn', msg: string) => void;
}

/** Set by the host on a Chief of Staff's managed Codex terminals: its harness folder. */
export const COS_LABEL = 'gjetr.codex.cos';

export function hcSessionTargets(opts: HcTargetsOptions): Targets & { owns(lineId: string): boolean } {
	const { hc, state } = opts;
	const waitS = opts.waitS ?? 300;
	const maxRounds = opts.maxRounds ?? 6;

	const sleep = (ms: number) => new Promise<void>((r) => (opts.clock ? opts.clock.after(ms, r) : r()));
	const nowIso = () => new Date(opts.clock ? opts.clock.now() : Date.now()).toISOString();

	/** Per line: the last activity seen and when it changed (for terminals hc has no status time for). */
	const seen = new Map<string, { activity: LineActivity; at: string }>();
	/**
	 * Lines whose `hc send` came back blocked (a dialog or a question in the terminal). hc's own
	 * status may not say so, so the line is `waiting` until hc shows it moved on (status or turn
	 * changed since we first listed it blocked). `null`: not listed since it blocked.
	 */
	const blocked = new Map<string, { status: string | null; turn: number | null } | null>();
	const markBlocked = (addr: string) => blocked.set(`${PREFIX}${addr}`, null);

	function activityFor(id: string, t: HerdrTerminal): LineActivity {
		const status = t.status?.state ?? null;
		const turn = t.turn;
		if (blocked.has(id)) {
			const at = blocked.get(id);
			if (at === null) blocked.set(id, { status, turn });
			else if (at && (at.status !== status || at.turn !== turn)) blocked.delete(id);
			if (blocked.has(id)) return 'waiting';
		}
		return activityOfAttention(attentionOf(t));
	}

	async function answer(addr: string, marker: string): Promise<{ text: string; lowFidelity: boolean } | null> {
		try {
			for (let attempt = 0; attempt < (opts.clock ? 10 : 1); attempt++) {
				if (attempt) await sleep(500);
				const session = state.terminal(addr)?.labels[LABEL_SESSION];
				const path = session ? (JSON.parse(session) as { transcript?: string }).transcript : undefined;
				if (!path) continue;
				const text = lastAssistantText(await hc.readTail(machineOf(addr), path), marker);
				if (text) return { text, lowFidelity: false };
			}
		} catch (e) {
			opts.log?.('warn', `transcript for ${addr}: ${String(e)}`);
		}
		const screen = (await hc.screen(addr, 40).catch(() => '')).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
		return screen.length ? { text: screen.slice(-15).join('\n'), lowFidelity: true } : null;
	}

	async function* run(addr: string, req: DelegationRequest): AsyncGenerator<DelegationEvent> {
		const sent = await hc.send(addr, sessionPrompt(req, opts.handoff, opts.vars?.()), { timeoutS: waitS });
		opts.log?.('info', `hc send ${addr}: ${JSON.stringify(sent)}`);
		if (!sent.started && sent.status === 'blocked') {
			markBlocked(addr);
			yield { type: 'result', text: 'The session is waiting for your choice in the terminal.', status: 'question', final: true };
			return;
		}
		if (!sent.started) {
			yield { type: 'failed', message: sent.status === 'working' ? 'The session is busy' : `The session did not take it (${sent.status ?? 'unknown'})` };
			return;
		}
		blocked.delete(`${PREFIX}${addr}`);
		yield { type: 'accepted' };
		let status = sent.wait?.status;
		for (let round = 1; status === 'working' && round < maxRounds; round++) {
			yield { type: 'progress', text: 'The session is still working.' };
			status = (await hc.wait(addr, { timeoutS: waitS })).status;
		}
		if (status === 'working') {
			yield { type: 'result', text: 'The session is still working; ask again later and I will check.', status: 'ok', final: true };
			return;
		}
		if (status === 'blocked') {
			markBlocked(addr);
			yield { type: 'result', text: 'The session is waiting for your choice in the terminal.', status: 'question', final: true };
			return;
		}
		const a = await answer(addr, JSON.stringify(req.text).slice(1, -1).slice(0, 60));
		if (!a) yield { type: 'result', text: 'The session is done, but I could not find its answer.', status: 'ok', final: true };
		else yield { type: 'result', text: a.lowFidelity ? `From the screen:\n---\n${a.text}` : a.text, status: 'ok', final: true };
	}

	/** The terminal a line's text goes to: a managed Codex's TUI rather than its server. */
	function termOf(lineId: string): string {
		const addr = addrOf(lineId);
		const t = state.terminal(addr);
		if (t?.labels[MANAGED.role] !== 'server') return addr;
		const tui = state.terminals().find((x) => x.state === 'live' && x.labels[MANAGED.role] === 'tui' && x.labels[MANAGED.id] === t.labels[MANAGED.id]);
		if (!tui) throw new Error('This Codex session has no terminal yet. Call it, or write to it in the app.');
		return tui.address;
	}

	return {
		owns: (lineId) => lineId.startsWith(PREFIX),
		async list(): Promise<LineInfo[]> {
			const all = state.terminals();
			const tuis = new Map<string, HerdrTerminal>();
			for (const t of all) if (t.state === 'live' && t.labels[MANAGED.role] === 'tui' && t.labels[MANAGED.id]) tuis.set(t.labels[MANAGED.id]!, t);
			return all.flatMap((s): LineInfo[] => {
				const id = lineIdOf(s);
				// A Chief of Staff's own terminals (design 09, ADR-0002) are the CoS line, not a session line.
				if (!id || s.labels[COS_LABEL]) return [];
				const role = s.labels[MANAGED.role];
				// A managed Codex is listed once, from its server; a TUI from before the server label is its own line.
				if (role === 'tui' && s.labels[MANAGED.server]) return [];
				const tui = role === 'server' ? tuis.get(s.labels[MANAGED.id] ?? '') : undefined;
				if (tui && !tui.labels[MANAGED.server]) return [];
				// What the line shows comes from the agent's own terminal: the TUI, else the server alone.
				const t = tui ?? s;
				const remote = machineOf(t.address);
				const base = t.cwd.split('/').filter(Boolean).at(-1) ?? t.address;
				const where = t.labels.where || null;
				// A managed Codex is called by the name it was given, else its folder (its TUI's name is made up).
				const title = role === 'server' ? (s.labels[MANAGED.name] ?? base) : (t.name ?? base);
				const subtitle = [remote, where ?? (t.name ? base : null)].filter(Boolean).join(' · ');
				const machine = remote ?? opts.machine;
				const activity = activityFor(id, t);
				const prev = seen.get(id);
				// hc's own time of the last status change survives our restarts; a waiting we inferred has none.
				const hcMs = blocked.has(id) ? null : t.statusMs;
				const changedAt = hcMs !== null ? new Date(hcMs).toISOString() : prev && prev.activity === activity ? prev.at : nowIso();
				seen.set(id, { activity, at: changedAt });
				const agent = role === 'server' ? 'codex' : agentOf(t);
				return [{
					id, kind: 'session', title, ...(subtitle ? { subtitle } : {}),
					state: t.status?.state === 'working' ? 'working' : 'idle', unheard: 0,
					...(machine ? { machine } : {}), activity, ...(agent ? { agent } : {}),
					...(where ? { where } : {}), ...(t.cwd ? { cwd: t.cwd } : {}), changedAt,
				}];
			});
		},
		delegate(lineId, req) {
			return (async function* () {
				try {
					yield* run(termOf(lineId), req);
				} catch (e) {
					yield { type: 'failed', message: e instanceof Error ? e.message : String(e) } as DelegationEvent;
				}
			})();
		},
		watch(onChange) {
			return state.watch(() => onChange());
		},
		async read(lineId, lines) {
			if (!lineId.startsWith(PREFIX)) throw new NotATerminal(lineId);
			return stripAnsi(await hc.screen(termOf(lineId), lines));
		},
		async cancel(lineId) {
			await Promise.resolve().then(() => hc.interrupt(termOf(lineId))).catch(() => {});
		},
	};
}
