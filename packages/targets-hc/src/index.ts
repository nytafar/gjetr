// hcSessionTargets: every live Claude Code or Codex terminal in herdr (hc) is a line you can call
// (design 02, 4.4, extra). A delegation pastes the request into the terminal when it is idle, waits
// for the turn, and answers with the agent's last message from its transcript; the screen is a
// marked low-fidelity fallback. Internal seam: HcCli (real adapter in ./node, fake in tests).
import type { Clock, LineInfo } from '@gjetr-live/protocol';
import type { DelegationEvent, DelegationRequest, Targets } from '@gjetr-live/engine';

export interface HcTerminal {
	address: string;
	machine?: string | null;
	agent?: string | null;
	name?: string | null;
	cwd?: string;
	where?: string | null;
	state?: string;
	status?: string | null;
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
	screen(addr: string, lines: number): Promise<string>;
	readFile(machine: string | null, path: string): Promise<string>;
	interrupt(addr: string): Promise<void>;
}

export const AGENTS = new Set(['claude-code', 'claude', 'codex']);
const PREFIX = 'hc:';

export const lineIdOf = (t: HcTerminal) => `${PREFIX}${t.machine ? `${t.machine}/` : ''}${t.address}`;
export const addrOf = (lineId: string) => lineId.slice(PREFIX.length);
const machineOf = (addr: string) => (addr.includes('/') ? addr.split('/')[0]! : null);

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
	log?: (level: 'info' | 'warn', msg: string) => void;
}

export function hcSessionTargets(opts: HcTargetsOptions): Targets & { owns(lineId: string): boolean } {
	const { hc } = opts;
	const waitS = opts.waitS ?? 300;
	const maxRounds = opts.maxRounds ?? 6;

	const sleep = (ms: number) => new Promise<void>((r) => (opts.clock ? opts.clock.after(ms, r) : r()));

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
			yield { type: 'result', text: 'Sesjonen venter på et valg fra deg i terminalen.', status: 'question', final: true };
			return;
		}
		if (!sent.started) {
			yield { type: 'failed', message: sent.status === 'working' ? 'Sesjonen er opptatt' : `Sesjonen tok ikke imot (${sent.status ?? 'ukjent'})` };
			return;
		}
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
				.map((t) => {
					const base = t.cwd?.split('/').filter(Boolean).at(-1) ?? t.address;
					const title = t.name ?? base;
					const subtitle = [t.machine, t.where ?? (t.name ? base : null)].filter(Boolean).join(' · ');
					return { id: lineIdOf(t), kind: 'session' as const, title, ...(subtitle ? { subtitle } : {}), state: t.status === 'working' ? ('working' as const) : ('idle' as const), unheard: 0 };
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
		async cancel(lineId) {
			await hc.interrupt(addrOf(lineId)).catch(() => {});
		},
	};
}
