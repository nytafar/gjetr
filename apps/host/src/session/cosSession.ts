// The Chief of Staff as a Codex session in a harness folder (design 09, ADR-0002): a managed Codex
// in herdr on this machine, labelled with its folder, on one long-lived thread. `ensure` finds it,
// or brings it back: a server that is gone (or a socket that no longer answers) is replaced by a new
// one that resumes the same thread, and the TUI is attached again.
//
// The state file holds the folder (written by `gjetr-live cos init`) and the thread, once there is one.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AppServer } from '@gjetr-live/codex';
import type { Clock } from '@gjetr-live/protocol';
import type { HerdrTerminal } from '@gjetr-live/herdr';
import { L, type ManagedBinding, type ManagedCodex } from './managed.ts';

export interface CosSessionState {
	/** The harness folder. */
	cwd: string;
	/** The terminal's name in herdr. */
	name?: string;
	/** The thread, once the first message made it. */
	threadId?: string;
}

export const COS_FIRST_MESSAGE = 'Gjetr started this session as the Chief of Staff. Read AGENTS.md, then reply in one short line that you are ready.';
export const COS_NOT_SET_UP = 'No Chief of Staff session is set up. Run `gjetr-live cos init <folder>` first.';

/** A herdr terminal name for the CoS: 1-32 of a-z 0-9 - _ (hc refuses others), from the voice's name. */
export function terminalName(name?: string): string {
	const slug = (name ?? '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'o').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
	return slug || 'cos';
}

export function readCosState(file: string): CosSessionState | null {
	if (!existsSync(file)) return null;
	try {
		const v = JSON.parse(readFileSync(file, 'utf8')) as Partial<CosSessionState>;
		return typeof v.cwd === 'string' && v.cwd ? { cwd: v.cwd, ...(v.name ? { name: v.name } : {}), ...(v.threadId ? { threadId: v.threadId } : {}) } : null;
	} catch {
		return null;
	}
}

export function writeCosState(file: string, st: CosSessionState): void {
	writeFileSync(file, JSON.stringify(st, null, 2) + '\n', { mode: 0o600 });
}

export interface CosSessionDeps {
	file: string;
	managed: ManagedCodex;
	/** The live bindings now. */
	bindings: () => Map<string, ManagedBinding>;
	connect: (sock: string) => Promise<AppServer>;
	clock: Clock;
	log?: (level: 'info' | 'warn', msg: string) => void;
	/** How long a new server may take to listen. */
	listenMs?: number;
	/** Resolves once the bindings reflect herdr (its first snapshot): before that, a missing CoS only looks missing. */
	ready?: () => Promise<void>;
}

export interface CosSession {
	state(): CosSessionState | null;
	/** The CoS's live binding with its thread, if there is one now (no starting). */
	binding(): ManagedBinding | null;
	/** The CoS's binding with a thread: found, or started. `broken`: a socket that did not answer. */
	ensure(broken?: string): Promise<ManagedBinding>;
}

/** Only the configured fused CoS's interactive terminal carries the stable CoS line in the workspace. */
export function cosWorkspaceLineId(
	t: Pick<HerdrTerminal, 'address' | 'labels'>,
	fused: Pick<CosSession, 'binding'> | null,
	lineId: string,
): string | null {
	if (!fused || !t.labels[L.cos] || t.labels[L.role] !== 'tui') return null;
	return fused.binding()?.tui === t.address ? lineId : null;
}

/** The workspace's line of each terminal: the fused CoS's TUI on the stable CoS line, the others as [base] has them. */
export function cosLineIdOf(
	base: (t: HerdrTerminal) => string | null,
	fused: Pick<CosSession, 'binding'> | null,
	lineId: string,
): (t: HerdrTerminal) => string | null {
	return (t) => cosWorkspaceLineId(t, fused, lineId) ?? base(t);
}

export function cosSession(d: CosSessionDeps): CosSession {
	const log = d.log ?? (() => {});
	let pending: Promise<ManagedBinding> | null = null;

	const find = (cwd: string): ManagedBinding | null => {
		for (const b of d.bindings().values()) if (b.local && b.cos === cwd) return b;
		return null;
	};

	async function listening(sock: string): Promise<void> {
		const end = d.clock.now() + (d.listenMs ?? 15_000);
		for (;;) {
			try {
				(await d.connect(sock)).close();
				return;
			} catch (e) {
				if (d.clock.now() >= end) throw new Error(`the Chief of Staff's Codex did not start listening: ${e instanceof Error ? e.message : String(e)}`);
				await new Promise<void>((r) => d.clock.after(250, r));
			}
		}
	}

	async function run(broken?: string): Promise<ManagedBinding> {
		const st = readCosState(d.file);
		if (!st) throw new Error(COS_NOT_SET_UP);
		await d.ready?.();
		const save = (threadId: string) => {
			if (st.threadId !== threadId) writeCosState(d.file, { ...st, threadId });
		};
		let b = find(st.cwd);
		if (b && broken && b.sock === broken) {
			log('warn', `the Chief of Staff's Codex at ${b.server} does not answer; starting it again`);
			await d.managed.terminate(b).catch(() => {});
			b = null;
		}
		if (b?.thread) {
			save(b.thread);
			return b;
		}
		if (!b) {
			const started = await d.managed.start({ cwd: st.cwd, name: terminalName(st.name), cos: st.cwd, keep: true });
			b = started.binding;
			await listening(b.sock);
		}
		let r: { threadId: string; tui: string | null } | null = null;
		if (st.threadId) {
			r = await d.managed.resume(b, st.threadId, true).catch((e: unknown) => {
				log('warn', `could not resume the Chief of Staff's thread ${st.threadId}, starting a new one: ${String(e)}`);
				return null;
			});
		}
		r ??= await d.managed.first(b, COS_FIRST_MESSAGE, randomUUID(), undefined, true);
		save(r.threadId);
		log('info', `Chief of Staff session on ${b.server}, thread ${r.threadId}`);
		if (!r.tui) log('warn', `the Chief of Staff's terminal (TUI) did not start; the session runs on ${b.server} without one`);
		return { ...b, thread: r.threadId, tui: r.tui };
	}

	return {
		state: () => readCosState(d.file),
		binding() {
			const st = readCosState(d.file);
			const b = st ? find(st.cwd) : null;
			return b?.thread ? b : null;
		},
		ensure(broken) {
			if (!pending) pending = run(broken).finally(() => (pending = null));
			return pending;
		},
	};
}
