// A subagent or background command, followed while the reader has it open: the host is asked again a moment after
// each answer, until the job has ended. What did not change keeps its objects, so nothing is drawn again for it.
import type { SessionJob3 } from '@gjetr/protocol/v3';
import type { CommandOutput } from '@plugin/native/backgroundJobs';
import type { ConversationState, Turn } from '@plugin/native/conversation';
import type { SubagentTranscript } from '@plugin/native/subagents';
import { pluginTurn3 } from './hostSession3';

/** How long after an answer the next one is asked for. */
export const JOB_POLL_MS = 2000;

export interface JobClock {
	set(fn: () => void, ms: number): unknown;
	clear(handle: unknown): void;
}
const real: JobClock = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/** One job as the host last told it. */
class Followed {
	/** Null before the first answer. */
	job: SessionJob3 | null = null;
	/** Why the newest ask failed, or null. */
	failed: string | null = null;
	private readonly listeners = new Set<() => void>();
	private said = '';
	private timer: unknown = null;
	private released = false;

	constructor(
		private readonly ask: () => Promise<SessionJob3>,
		private readonly clock: JobClock,
	) {
		void this.read();
	}

	private async read(): Promise<void> {
		this.timer = null;
		try {
			const job = await this.ask();
			this.failed = null;
			this.job = job;
		} catch (error) {
			this.failed = error instanceof Error ? error.message : String(error);
		}
		if (this.released) return;
		const said = JSON.stringify([this.job, this.failed]);
		if (said !== this.said) {
			this.said = said;
			for (const listener of [...this.listeners]) listener();
		}
		// A link that fell comes back; a job that has ended has said its last.
		if (this.failed !== null || this.job?.running) this.timer = this.clock.set(() => void this.read(), JOB_POLL_MS);
	}

	on(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	release(): void {
		this.released = true;
		this.listeners.clear();
		if (this.timer !== null) this.clock.clear(this.timer);
	}
}

/** What a command has printed, as the plugin's window shows it. */
export function followCommand(ask: () => Promise<SessionJob3>, clock = real): CommandOutput {
	const f = new Followed(ask, clock);
	return {
		get text() {
			return f.job?.text ?? '';
		},
		// Until the first answer: it was at work when it was opened.
		get running() {
			return f.job?.running ?? true;
		},
		get problem() {
			return f.job?.problem ?? f.failed;
		},
		on: (listener) => f.on(listener),
		release: () => f.release(),
	};
}

const failure = (text: string): Turn => ({ id: 'failed', prompt: '', entries: [{ kind: 'notice', text, at: '', tone: 'warn' }], headings: [] });

/** A subagent's conversation, as the plugin's window shows it. */
export function followSubagent(ask: () => Promise<SessionJob3>, clock = real): SubagentTranscript {
	const f = new Followed(ask, clock);
	/** By turn id: as the host sent it, and as the plugin draws it. */
	let made = new Map<string, { sent: string; turn: Turn }>();
	let from: SessionJob3 | null = null;
	let state: ConversationState = { turns: [], raw: {} };
	return {
		get state() {
			if (f.job && f.job !== from) {
				from = f.job;
				const next = new Map<string, { sent: string; turn: Turn }>();
				const turns = (f.job.turns ?? []).map((t) => {
					const sent = JSON.stringify(t);
					const had = made.get(t.id);
					const one = had?.sent === sent ? had : { sent, turn: pluginTurn3(t) };
					next.set(t.id, one);
					return one.turn;
				});
				made = next;
				state = { turns, raw: {} };
			}
			// Nothing was ever read: the window says why, rather than stay empty.
			return !f.job && f.failed ? { turns: [failure(f.failed)], raw: {} } : state;
		},
		get running() {
			return f.job?.running ?? f.failed === null;
		},
		get progress() {
			return f.job ? { calls: f.job.calls ?? 0, ...(f.job.facts ? { facts: f.job.facts } : {}) } : undefined;
		},
		on: (listener) => f.on(listener),
		release: () => f.release(),
	};
}
