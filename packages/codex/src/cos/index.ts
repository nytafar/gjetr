// cosTargets: the Chief of Staff line (design 02, 4.5). One persistent Codex thread with its own
// developer instructions (prompts/cos.md); each delegation is one turn on it. Turns run one at a
// time in arrival order; a request that arrives while a turn runs waits for it (steering would merge
// two answers into one; deferred until we see that queueing is too slow in use).
// Commentary messages become progress, the final answer becomes the result.
import type { DelegationOutcome, LineInfo } from '@gjetr-live/protocol';
import { DEFAULT_PROMPT_VARS, renderPrompt, type DelegationEvent, type DelegationRequest, type PromptVars, type Targets } from '@gjetr-live/engine';
import type { AppServer } from '../appserver/index.ts';

export interface CosOptions {
	appServer: () => AppServer | null;
	/** prompts/cos.md as a template: `{{user}}` and `{{language}}` are filled from `vars` when the thread starts or resumes. */
	instructions: string;
	/** Who the user is and the language to answer in, as the host's settings say now. Default: the user, English. */
	vars?: () => PromptVars;
	cwd: string;
	approvalPolicy: 'never' | 'on-request' | 'untrusted';
	sandbox: 'danger-full-access' | 'workspace-write' | 'read-only';
	model?: string;
	/** Reasoning effort for each CoS turn (e.g. 'medium'); Codex's own default when unset. */
	effort?: string;
	/** Codex service tier: 'priority' is Fast mode. Codex's default when unset. */
	serviceTier?: string;
	/** Remembers the CoS thread across restarts. */
	threadStore: { load(): string | null; save(id: string): void };
	log?: (level: 'info' | 'warn', msg: string) => void;
	lineId?: string;
	title?: string;
}

type Job = {
	req: DelegationRequest;
	push(e: DelegationEvent | null): void;
	turnId: string | null;
	cancelled: boolean;
};

/** An async queue feeding one AsyncIterable. null ends it. */
function channel<T>(): { push(v: T | null): void; iterable: AsyncIterable<T> } {
	const buf: Array<T | null> = [];
	let wake: (() => void) | null = null;
	return {
		push(v) {
			buf.push(v);
			wake?.();
			wake = null;
		},
		iterable: {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					while (buf.length === 0) await new Promise<void>((r) => (wake = r));
					const v = buf.shift()!;
					if (v === null) return;
					yield v;
				}
			},
		},
	};
}

/** The outcome tags prompts/cos.md tells CoS to open each answer with. */
const OUTCOMES: ReadonlySet<string> = new Set<DelegationOutcome>(['sent', 'started', 'done', 'checked', 'waiting', 'failed']);

/**
 * The outcome CoS reports with the tag its answer opens with (`[sent]`, `[done]`, …; markdown around it
 * allowed), and the answer without the tag. No known tag: no outcome, and the text as it was.
 */
export function outcomeTag(text: string): { outcome?: DelegationOutcome; text: string } {
	const m = /^[\s*_#>`]*\[(\w+)\][*_`]*\s*/.exec(text);
	const word = m?.[1]?.toLowerCase();
	if (!m || !word || !OUTCOMES.has(word)) return { text };
	return { outcome: word as DelegationOutcome, text: text.slice(m[0].length) };
}

/** The outcome alone (see outcomeTag). */
export function statusWord(text: string): DelegationOutcome | undefined {
	return outcomeTag(text).outcome;
}

/** The first words of a request, to name it in a context line. */
function firstWords(text: string, n = 5): string {
	const words = text.trim().split(/\s+/);
	return words.length > n ? `${words.slice(0, n).join(' ')} …` : words.join(' ');
}

/**
 * One CoS turn's input: a context line (the request's id, whether it came on a call or typed, the
 * other requests on the line still open, by id and first words, and the language to answer in) so
 * CoS can see repeats and corrections without guessing, then the user's words.
 */
export function formatRequest(req: DelegationRequest, open: readonly DelegationRequest[] = [], vars: PromptVars = DEFAULT_PROMPT_VARS): string {
	const via = req.via === 'call' ? ', on a call' : req.via === 'text' ? ', typed' : '';
	const others = open.length
		? `Other open requests: ${open.map((o) => `${o.id} "${firstWords(o.text)}"`).join(', ')}.`
		: 'No other open requests.';
	const who = renderPrompt('{{User}}', vars);
	const words = req.via === 'text' ? `${who} wrote: "${req.text}"` : `${who} said (speech recognition, may contain errors): "${req.text}"`;
	return `Request ${req.id}${via}. ${others} Answer in ${vars.language}.\n${words}`;
}

/** What the session view needs to show CoS's own Codex thread (design 05 §10, now in scope). */
export interface CosThreadSource {
	readonly lineId: string;
	/** The thread CoS uses (or will resume on its next turn); null before its first. */
	threadId(): string | null;
	/** CoS's App Server, the one its turns run on; null while it restarts. */
	appServer(): AppServer | null;
	/** A new thread replaced the old one (the old could not be resumed). */
	onThread(h: (threadId: string) => void): () => void;
}

export function cosTargets(opts: CosOptions): Targets & CosThreadSource & { readonly busy: boolean } {
	const lineId = opts.lineId ?? 'cos';
	const log = opts.log ?? (() => {});
	const vars = () => opts.vars?.() ?? DEFAULT_PROMPT_VARS;
	const queue: Job[] = [];
	let current: Job | null = null;
	let thread: { server: AppServer; id: string } | null = null;
	const threadListeners = new Set<(id: string) => void>();
	/** How CoS's last turn ended, for the line's activity: waiting (on the user), done, or failed. */
	let last: { outcome: 'waiting' | 'done'; at: string } | null = null;
	let changedAt = new Date().toISOString();
	const changed = () => {
		changedAt = new Date().toISOString();
	};

	const threadParams = () => ({
		cwd: opts.cwd,
		approvalPolicy: opts.approvalPolicy,
		sandbox: opts.sandbox,
		developerInstructions: renderPrompt(opts.instructions, vars()),
		...(opts.model ? { model: opts.model } : {}),
		...(opts.serviceTier ? { serviceTier: opts.serviceTier } : {}),
	});

	async function ensureThread(server: AppServer): Promise<string> {
		if (thread && thread.server === server) return thread.id;
		const saved = opts.threadStore.load();
		if (saved) {
			try {
				await server.request('thread/resume', { threadId: saved, excludeTurns: true, ...threadParams() }, { timeoutMs: 30_000 });
				thread = { server, id: saved };
				return saved;
			} catch (e) {
				log('warn', `could not resume CoS thread ${saved}, starting a new one: ${String(e)}`);
			}
		}
		const r = await server.request<{ thread: { id: string } }>('thread/start', threadParams(), { timeoutMs: 30_000 });
		opts.threadStore.save(r.thread.id);
		thread = { server, id: r.thread.id };
		for (const h of [...threadListeners]) h(r.thread.id);
		return r.thread.id;
	}

	async function runJob(job: Job): Promise<void> {
		const server = opts.appServer();
		if (!server) return job.push({ type: 'failed', message: 'Codex is not running' });
		let threadId: string;
		try {
			threadId = await ensureThread(server);
		} catch (e) {
			return job.push({ type: 'failed', message: `could not start the CoS thread: ${String(e)}` });
		}
		if (job.cancelled) return;
		let finalText: string | null = null;
		const done = new Promise<void>((resolve) => {
			const offs: Array<() => void> = [];
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				for (const o of offs) o();
				resolve();
			};
			offs.push(server.on('item/completed', (p) => {
				if (p?.threadId !== threadId || (job.turnId && p.turnId !== job.turnId)) return;
				const item = p.item;
				if (item?.type !== 'agentMessage' || typeof item.text !== 'string' || !item.text.trim()) return;
				if (item.phase === 'final_answer') finalText = item.text;
				else job.push({ type: 'progress', text: item.text });
			}));
			offs.push(server.on('turn/completed', (p) => {
				if (p?.threadId !== threadId || (job.turnId && p.turn?.id !== job.turnId)) return;
				const status = p.turn?.status;
				// Interrupted or failed: neither waiting nor done.
				const tagged = finalText !== null ? outcomeTag(finalText) : null;
				last = status === 'completed' ? { outcome: tagged?.outcome === 'waiting' ? 'waiting' : 'done', at: new Date().toISOString() } : null;
				changed();
				if (status === 'completed' && tagged) {
					// The tag leaves the text and travels as its outcome; [waiting] (on the user) makes it a question.
					const { outcome, text } = tagged;
					job.push({ type: 'result', text, status: outcome === 'waiting' ? 'question' : 'ok', final: true, ...(outcome ? { outcome } : {}) });
				}
				else if (status === 'completed') job.push({ type: 'result', text: 'Done, without an answer.', status: 'ok', final: true });
				else if (status === 'interrupted') job.push({ type: 'failed', message: 'interrupted' });
				else job.push({ type: 'failed', message: String(p.turn?.error?.message ?? status ?? 'turn failed') });
				finish();
			}));
			server.onEnd(() => {
				if (settled) return;
				job.push({ type: 'failed', message: 'Codex stopped' });
				finish();
			});
		});
		try {
			const r = await server.request<{ turn: { id: string } }>('turn/start', {
				threadId,
				clientUserMessageId: job.req.id,
				input: [{ type: 'text', text: formatRequest(job.req, queue.filter((j) => !j.cancelled).map((j) => j.req), vars()), text_elements: [] }],
				...(opts.effort ? { effort: opts.effort } : {}),
			}, { timeoutMs: 30_000 });
			job.turnId = r.turn.id;
			if (job.cancelled) await server.request('turn/interrupt', { threadId, turnId: r.turn.id }).catch(() => {});
		} catch (e) {
			// A stale thread (deleted, or from another Codex home) gets replaced next time.
			if (thread?.id === threadId) thread = null;
			opts.threadStore.save('');
			return job.push({ type: 'failed', message: `turn/start: ${String(e)}` });
		}
		await done;
	}

	async function pump(): Promise<void> {
		if (current) return;
		while ((current = queue.shift() ?? null)) {
			const job = current;
			changed();
			if (!job.cancelled) {
				job.push({ type: 'accepted' });
				await runJob(job).catch((e: unknown) => job.push({ type: 'failed', message: String(e) }));
			}
			job.push(null);
		}
		changed();
	}

	return {
		get busy() {
			return current !== null;
		},
		lineId,
		threadId() {
			return thread?.id ?? (opts.threadStore.load() || null);
		},
		appServer: opts.appServer,
		onThread(h) {
			threadListeners.add(h);
			return () => threadListeners.delete(h);
		},
		async list(): Promise<LineInfo[]> {
			const queued = queue.filter((j) => !j.cancelled).length;
			// Working, else how the last turn ended: waiting on the user ([waiting] …) or done.
			const activity = current ? 'working' : last?.outcome ?? 'idle';
			return [{
				id: lineId,
				kind: 'cos',
				title: opts.title ?? 'Chief of Staff',
				...(queued ? { subtitle: `${queued} queued` } : {}),
				state: opts.appServer() ? (current ? 'working' : 'idle') : 'offline',
				unheard: 0,
				pinned: true,
				activity,
				changedAt,
			}];
		},
		delegate(target, req) {
			const ch = channel<DelegationEvent>();
			if (target !== lineId) {
				ch.push({ type: 'failed', message: `unknown line ${target}` });
				ch.push(null);
				return ch.iterable;
			}
			queue.push({ req, push: ch.push, turnId: null, cancelled: false });
			changed();
			void pump();
			return ch.iterable;
		},
		async cancel(target, delegationId) {
			if (target !== lineId) return;
			const queued = queue.find((j) => j.req.id === delegationId);
			if (queued) queued.cancelled = true;
			if (current?.req.id === delegationId) {
				current.cancelled = true;
				const server = opts.appServer();
				if (server && thread && current.turnId) await server.request('turn/interrupt', { threadId: thread.id, turnId: current.turnId }).catch(() => {});
			}
		},
	};
}
