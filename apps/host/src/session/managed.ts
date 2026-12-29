// ManagedCodex (design 05, 3.2 and 5.6; ADR-0023): one App Server per agent on a private Unix
// socket, the TUI as `codex resume --remote`, the binding in Gjetr Obsidian's `gjetr.codex.*`
// labels so both clients see the same agents. Written new; the labels, names and argv are the
// plugin's, unchanged.
//
// Invariants: `thread/start` goes once per server process; a thread is adopted only from the answer
// to our own call; no thread is made without a prompt from the user.
import type { AppServer } from '@gjetr/codex';
import type { HerdrTerminal } from '@gjetr/herdr';
import type { Clock } from '@gjetr/protocol';
import type { CatalogEntry } from '@gjetr/plugin/commands';
import { codexCommands, codexInput } from './commands.ts';
import type { StartOptions, Permissions } from './agentArgv.ts';

export const L = {
	id: 'gjetr.codex',
	role: 'gjetr.codex.role',
	scope: 'gjetr.codex.scope',
	thread: 'gjetr.codex.thread',
	gen: 'gjetr.codex.gen',
	sock: 'gjetr.codex.sock',
	bin: 'gjetr.codex.bin',
	ver: 'gjetr.codex.ver',
	started: 'gjetr.codex.started',
	first: 'gjetr.codex.first',
	name: 'gjetr.codex.name',
	/** The harness folder of a Chief of Staff that runs as this managed Codex (design 09, ADR-0002). */
	cos: 'gjetr.codex.cos',
	/** On a TUI: its server's address, so both are one line (targets-hc MANAGED.server). */
	server: 'gjetr.codex.server',
	/** What its thread is to start with, until it has one. */
	model: 'gjetr.codex.model',
	effort: 'gjetr.codex.effort',
	/** `auto` or `skip` (agentArgv.ts), if the host's setting still says so when its thread starts. */
	permissions: 'gjetr.codex.permissions',
} as const;
export const SPACE_LABEL = 'herdr.space';
/** Who asked for the start (`term.start`'s `origin`). On a managed Codex both terminals carry it. */
export const LABEL_ORIGIN = 'gjetr.origin';

export const MIN_CODEX_VERSION = '0.172.0';
export const TESTED_CODEX_VERSIONS = ['0.172.0', '0.174.0'];
export const MAX_SOCKET_PATH_BYTES = 99;
export const REMOTE_CODEX = 'The session view for Codex on other machines comes later.';
export const NOT_CONFIRMED = 'Codex did not confirm the new thread. Nothing was started.';

export interface ManagedBinding {
	bindingId: string;
	gen: number;
	sock: string;
	bin: string;
	version: string;
	scope: string;
	/** The committed thread; null for a draft (no first message yet). */
	thread: string | null;
	/** The server terminal (the newest generation that is live). */
	server: string;
	/** The TUI terminal, when one is live. */
	tui: string | null;
	name: string | null;
	cwd: string;
	/** On the host's own machine (phase 2 reaches only those sockets). */
	local: boolean;
	/** The harness folder, when this is a Chief of Staff's session. */
	cos?: string | null;
	/** What asked for it (LABEL_ORIGIN). */
	origin?: string | null;
	/** What its thread is to start with. */
	options?: StartOptions;
}

const lab = (t: HerdrTerminal, k: string): string | null => {
	const v = t.labels[k];
	return typeof v === 'string' && v.trim() ? v.trim() : null;
};

/** Every binding the live terminals carry, by binding id. */
export function readBindings(terminals: Iterable<HerdrTerminal>): Map<string, ManagedBinding> {
	const servers = new Map<string, HerdrTerminal>();
	const tuis = new Map<string, HerdrTerminal>();
	for (const t of terminals) {
		if (t.state !== 'live') continue;
		const id = lab(t, L.id);
		if (!id) continue;
		const role = lab(t, L.role);
		if (role === 'server') {
			const had = servers.get(id);
			if (!had || Number(lab(t, L.gen) ?? 1) > Number(lab(had, L.gen) ?? 1)) servers.set(id, t);
		} else if (role === 'tui') tuis.set(id, t);
	}
	const out = new Map<string, ManagedBinding>();
	for (const [id, s] of servers) {
		const sock = lab(s, L.sock);
		const bin = lab(s, L.bin);
		if (!sock || !bin) continue;
		const tui = tuis.get(id) ?? null;
		out.set(id, {
			bindingId: id,
			gen: Number(lab(s, L.gen) ?? 1) || 1,
			sock,
			bin,
			version: lab(s, L.ver) ?? '',
			scope: lab(s, L.scope) ?? '',
			thread: lab(s, L.thread) ?? (tui ? lab(tui, L.thread) : null),
			server: s.address,
			tui: tui?.address ?? null,
			name: lab(s, L.name),
			cwd: s.cwd,
			local: !s.address.includes('/'),
			cos: lab(s, L.cos),
			origin: lab(s, LABEL_ORIGIN),
			options: { ...(lab(s, L.model) ? { model: lab(s, L.model)! } : {}), ...(lab(s, L.effort) ? { effort: lab(s, L.effort)! } : {}), ...(isPermissions(lab(s, L.permissions)) ? { permissions: lab(s, L.permissions) as Permissions } : {}) },
		});
	}
	return out;
}

export function serverName(bindingId: string): string {
	return `gjetr-codex-${bindingId.slice(0, 8)}`;
}

export function serverArgv(dir: string, codex: string, bindingId: string, gen: number): string[] {
	return ['sh', '-c', 'umask 077; mkdir -p "$1" && exec "$2" app-server --listen "unix://$1/$3"', 'sh', dir, codex, `${bindingId}.${gen}.sock`];
}

/**
 * [name] as hc takes a terminal's name: lower case, a-z 0-9 - _ only, at most [max]; empty when nothing is
 * left. One shaped like a terminal's id (t7) gets a prefix.
 */
export function hcName(name: string, max: number): string {
	const n = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, max).replace(/[-_]+$/, '');
	return /^t[0-9a-z]{1,6}$/.test(n) && /\d/.test(n) ? `a-${n}`.slice(0, max) : n;
}

const isPermissions = (x: string | null): boolean => x === 'auto' || x === 'skip';
const THREAD_PERMISSIONS: Record<Permissions, Record<string, unknown>> = {
	auto: { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' },
	skip: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
};

/** `thread/start` for a binding: its folder, and what it was started with. `now`: the host's setting now, for its origin. */
function threadStart(b: ManagedBinding, now: Permissions | undefined): Record<string, unknown> {
	const { model, effort, permissions } = b.options ?? {};
	// Of what it was started under and what is set now, the one that lets less through.
	const as = permissions && now ? (permissions === 'skip' && now === 'skip' ? 'skip' : 'auto') : undefined;
	return {
		cwd: b.cwd,
		...(model ? { model } : {}),
		...(effort ? { config: { model_reasoning_effort: effort } } : {}),
		...(as ? THREAD_PERMISSIONS[as] : {}),
	};
}

/** Waits until a server just started listens on its socket; throws what it last said when it does not. */
export async function untilListening(connect: (sock: string) => Promise<AppServer>, sock: string, clock: Clock, ms = 15_000): Promise<void> {
	const end = clock.now() + ms;
	for (;;) {
		try {
			(await connect(sock)).close();
			return;
		} catch (e) {
			if (clock.now() >= end) throw e;
			await new Promise<void>((r) => clock.after(250, r));
		}
	}
}

export function tuiArgv(codex: string, sock: string, threadId: string): string[] {
	return [codex, 'resume', '--remote', `unix://${sock}`, threadId];
}

const PREFLIGHT = [
	'p=$1; f=$(command -v "$p" 2>/dev/null) || f=;',
	'[ -n "$f" ] || for d in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin"; do [ -x "$d/$p" ] && { f=$d/$p; break; }; done;',
	'echo "os=$(uname -s)"; echo "bin=$f";',
	'if [ -n "$f" ]; then echo "ver=$("$f" --version </dev/null 2>/dev/null | head -n 1)";',
	'if "$f" app-server --help </dev/null 2>&1 | grep -q "unix://"; then echo listen=1; else echo listen=0; fi;',
	'if "$f" resume --help </dev/null 2>&1 | grep -q -- "--remote"; then echo remote=1; else echo remote=0; fi; fi;',
	'echo "dir=${XDG_RUNTIME_DIR:-$HOME/.cache}/gjetr/codex"; echo ok',
].join(' ');

export type Preflight = { ok: true; codex: string; version: string; dir: string } | { ok: false; reason: string };

export function compareVersions(a: string, b: string): number {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
	return 0;
}

export function parsePreflight(stdout: string): Preflight {
	const lines = stdout.split('\n').map((l) => l.trim()).filter(Boolean);
	if (lines.at(-1) !== 'ok') return { ok: false, reason: 'The check on the machine did not finish.' };
	const f = new Map(lines.slice(0, -1).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as const));
	const os = f.get('os') ?? '';
	if (os !== 'Linux' && os !== 'Darwin') return { ok: false, reason: `Codex (managed) needs Linux or macOS, and this is ${os || 'unknown'}.` };
	const codex = f.get('bin') ?? '';
	if (!codex.startsWith('/')) return { ok: false, reason: 'Could not find codex on the machine.' };
	const version = /(\d+\.\d+\.\d+)/.exec(f.get('ver') ?? '')?.[1];
	if (!version) return { ok: false, reason: `${codex} did not say which version it is.` };
	if (compareVersions(version, MIN_CODEX_VERSION) < 0) return { ok: false, reason: `Codex ${version} is older than ${MIN_CODEX_VERSION}.` };
	if (f.get('listen') !== '1') return { ok: false, reason: `Codex ${version} cannot listen on a Unix socket.` };
	if (f.get('remote') !== '1') return { ok: false, reason: `Codex ${version} cannot open a remote session in its TUI.` };
	const dir = (f.get('dir') ?? '').replace(/\/+$/, '');
	if (!dir.startsWith('/')) return { ok: false, reason: 'The socket folder is not an absolute path.' };
	if (new TextEncoder().encode(`${dir}/00000000-0000-4000-8000-000000000000.1.sock`).length > MAX_SOCKET_PATH_BYTES) return { ok: false, reason: `Socketstien i ${dir} blir for lang.` };
	return { ok: true, codex, version, dir };
}

/** How a request to an App Server fails when its answer never came, rather than was no. */
export const UNANSWERED = /timeout|no answer|ended|closed/i;

type Request = <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;

export interface ManagedDeps {
	request: Request;
	/** Connects to a binding's socket (initialize done). */
	connect: (sock: string) => Promise<AppServer>;
	newId: () => string;
	now: () => number;
	program?: string;
	/** How an agent started for this origin asks for permission, by the host's setting now. Left out: as it does itself. */
	permissions?: (origin: string | undefined) => Permissions | undefined;
}

const b64 = (s: unknown) => (typeof s === 'string' ? new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0))) : '');
const addressOf = (r: unknown): string => {
	if (typeof r !== 'object' || r === null) return '';
	const o = r as Record<string, unknown>;
	if (typeof o.address === 'string') return o.address;
	return typeof o.terminal === 'object' && o.terminal !== null && typeof (o.terminal as Record<string, unknown>).address === 'string' ? ((o.terminal as Record<string, unknown>).address as string) : '';
};

/** How many times hc is asked to set the thread label. */
const LABEL_TRIES = 3;

/** The first message was asked for and its answer never came: Codex may have it. */
export class FirstUnconfirmed extends Error {}

export class ManagedCodex {
	readonly #d: ManagedDeps;
	/** Bindings whose first message is under way, so a second prompt does not start a second thread. */
	readonly #starting = new Set<string>();
	/** Threads started for a call that have no turn yet, by binding (threadForCall). */
	readonly #forCall = new Map<string, Promise<string>>();
	/** Threads that took a first message, or may have, by binding: what is said next goes there, whatever became of the label. */
	readonly #begun = new Map<string, string>();
	constructor(deps: ManagedDeps) {
		this.#d = deps;
	}

	#threadStart(b: ManagedBinding): Record<string, unknown> {
		return threadStart(b, this.#d.permissions?.(b.origin ?? undefined));
	}

	async preflight(cwd: string): Promise<Preflight> {
		const r = await this.#d.request<{ stdout?: string; code?: number }>('machine.exec', { argv: ['sh', '-c', PREFLIGHT, 'sh', this.#d.program ?? 'codex'], cwd, timeout: 20 }, { timeoutMs: 30_000 });
		return parsePreflight(b64(r?.stdout));
	}

	/**
	 * Step 2: the server terminal. Returns its address and the binding it carries; the session opens
	 * empty on it. `cos`: the harness folder of a Chief of Staff (labelled, so the host finds it).
	 * `keep`: hc recovers the terminal in place when it is lost. `labels`: more of them, for the server.
	 * `running`: called just before hc is asked to run it; until then nothing can have started.
	 */
	async start(o: { cwd: string; spaceId?: string; name?: string; cos?: string; keep?: boolean; labels?: Record<string, string>; options?: StartOptions; running?: () => void }): Promise<{ addr: string; bindingId: string; binding: ManagedBinding }> {
		const pf = await this.preflight(o.cwd);
		if (!pf.ok) throw new Error(pf.reason);
		for (let attempt = 0; ; attempt++) {
			const bindingId = this.#d.newId();
			const sock = `${pf.dir}/${bindingId}.1.sock`;
			const labels: Record<string, string> = {
				[L.id]: bindingId, [L.role]: 'server', [L.scope]: o.spaceId ? `space:${o.spaceId}` : `cwd:${o.cwd}`, [L.gen]: '1',
				[L.sock]: sock, [L.bin]: pf.codex, [L.ver]: pf.version, [L.started]: String(Math.floor(this.#d.now())),
				...(o.name ? { [L.name]: o.name } : {}),
				...(o.cos ? { [L.cos]: o.cos } : {}),
				...(o.options?.model ? { [L.model]: o.options.model } : {}),
				...(o.options?.effort ? { [L.effort]: o.options.effort } : {}),
				...(o.options?.permissions ? { [L.permissions]: o.options.permissions } : {}),
				...o.labels,
			};
			o.running?.();
			try {
				const r = await this.#d.request('terminal.run', { argv: serverArgv(pf.dir, pf.codex, bindingId, 1), cwd: o.cwd, name: serverName(bindingId), labels, ...(o.keep ? { keep: true } : {}) });
				const addr = addressOf(r);
				if (!addr) throw new Error('hc answered without a terminal address');
				const binding: ManagedBinding = {
					bindingId, gen: 1, sock, bin: pf.codex, version: pf.version, scope: labels[L.scope]!, thread: null, server: addr, tui: null,
					name: o.name ?? null, cwd: o.cwd, local: true, cos: o.cos ?? null, origin: o.labels?.[LABEL_ORIGIN] ?? null, options: o.options ?? {},
				};
				return { addr, bindingId, binding };
			} catch (e) {
				if ((e as { kind?: string }).kind === 'name_taken' && attempt === 0) continue;
				throw e;
			}
		}
	}

	/**
	 * Step 4: the first message. `thread/start`, `turn/start` with our clientUserMessageId, the
	 * thread label on the server (the commit point), then the TUI. Throws NOT_CONFIRMED when the
	 * thread was never confirmed; the server terminal is then removed.
	 */
	async first(b: ManagedBinding, text: string, clientUserMessageId: string, spaceId?: string, keep?: boolean): Promise<{ threadId: string; tui: string | null }> {
		if (b.thread) throw new Error('already started');
		if (this.#starting.has(b.bindingId)) throw new Error('busy');
		// A call started the thread and nobody has spoken yet: this text is its first turn, and
		// threadForCall labels it and starts the TUI.
		const forCall = this.#forCall.get(b.bindingId);
		if (forCall) {
			const threadId = await forCall;
			const as = await this.#d.connect(b.sock);
			try {
				await this.#turn(as, b.cwd, threadId, text, clientUserMessageId);
			} finally {
				as.close();
			}
			return { threadId, tui: null };
		}
		this.#starting.add(b.bindingId);
		let as: AppServer | null = null;
		try {
			as = await this.#d.connect(b.sock);
			const begun = this.#begun.get(b.bindingId);
			let threadId = begun ?? '';
			if (!begun) {
				try {
					const r = await as.request<{ thread?: { id?: string } }>('thread/start', this.#threadStart(b), { timeoutMs: 30_000 });
					threadId = r?.thread?.id ?? '';
					if (!threadId) throw new Error('no thread');
				} catch {
					await this.#d.request('terminal.kill', { terminal: b.server }).catch(() => {});
					throw new Error(NOT_CONFIRMED);
				}
				await this.#d.request('terminal.label', { terminal: b.server, labels: { [L.first]: threadId } }).catch(() => {});
			}
			const started = new Promise<void>((resolve) => {
				const off = as!.on('turn/started', (p: { threadId?: string }) => {
					if (p?.threadId === threadId) {
						off();
						resolve();
					}
				});
			});
			try {
				await this.#turn(as, b.cwd, threadId, text, clientUserMessageId);
				this.#begun.set(b.bindingId, threadId);
			} catch (e) {
				if (e instanceof FirstUnconfirmed) this.#begun.set(b.bindingId, threadId);
				throw e;
			}
			// Codex has the message: nothing after this makes it not sent.
			await Promise.race([started, new Promise((r) => setTimeout(r, 10_000))]);
			return { threadId, tui: await this.#commit(b, threadId, spaceId, keep) };
		} finally {
			this.#starting.delete(b.bindingId);
			as?.close();
		}
	}

	/**
	 * The thread label on the server, asked for again when hc fails, then the TUI. The TUI carries the thread
	 * too (readBindings), so it is started also when the label could not be set.
	 */
	async #commit(b: ManagedBinding, threadId: string, spaceId?: string, keep?: boolean): Promise<string | null> {
		for (let i = 0; i < LABEL_TRIES; i++) {
			try {
				await this.#d.request('terminal.label', { terminal: b.server, labels: { [L.thread]: threadId } });
				break;
			} catch {
				/* once more, then without it */
			}
		}
		return this.#tui(b, threadId, spaceId, keep);
	}

	/** The skills an agent nothing was said to yet has: it has no thread to ask through. */
	async commands(b: ManagedBinding): Promise<readonly CatalogEntry[]> {
		const as = await this.#d.connect(b.sock);
		try {
			return (await codexCommands((method, params) => as.request(method, params), b.cwd)).filter((entry) => entry.kind === 'skill');
		} finally {
			as.close();
		}
	}

	async #turn(as: AppServer, cwd: string, threadId: string, text: string, clientUserMessageId: string): Promise<void> {
		const input = await codexInput(text, () => codexCommands((method, params) => as.request(method, params), cwd));
		try {
			await as.request('turn/start', { threadId, input, clientUserMessageId }, { timeoutMs: 30_000 });
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			throw UNANSWERED.test(message) ? new FirstUnconfirmed(message) : e;
		}
	}

	/**
	 * A call to a managed Codex that has no thread yet (design 09, ADR-0003): starts the thread
	 * without a turn, so nothing is written in the session, and returns it for the voice. Codex can
	 * resume a thread only once it has a turn, so the thread label and the TUI follow the first turn
	 * (the first handoff). Asked again before that, it returns the same thread.
	 */
	async threadForCall(b: ManagedBinding, keep?: boolean): Promise<string> {
		const has = b.thread ?? this.#begun.get(b.bindingId);
		if (has) return has;
		const had = this.#forCall.get(b.bindingId);
		if (had) return had;
		const p = (async () => {
			const as = await this.#d.connect(b.sock);
			let threadId: string;
			try {
				const r = await as.request<{ thread?: { id?: string } }>('thread/start', this.#threadStart(b), { timeoutMs: 30_000 });
				threadId = r?.thread?.id ?? '';
				if (!threadId) throw new Error(NOT_CONFIRMED);
			} catch (e) {
				as.close();
				throw e;
			}
			await this.#d.request('terminal.label', { terminal: b.server, labels: { [L.first]: threadId } }).catch(() => {});
			const space = b.scope.startsWith('space:') ? b.scope.slice(6) : undefined;
			const off = as.on('turn/started', (p: { threadId?: string }) => {
				if (p?.threadId !== threadId) return;
				off();
				this.#begun.set(b.bindingId, threadId);
				void this.#commit(b, threadId, space, keep).catch(() => {}).finally(() => as.close());
			});
			as.onEnd(() => this.#forCall.delete(b.bindingId));
			return threadId;
		})();
		this.#forCall.set(b.bindingId, p);
		p.catch(() => this.#forCall.delete(b.bindingId));
		return p;
	}

	/**
	 * A thread that already exists, on a new server (a Chief of Staff's one long-lived thread after
	 * its server was lost): `thread/resume`, the thread label, then the TUI.
	 */
	async resume(b: ManagedBinding, threadId: string, keep?: boolean): Promise<{ threadId: string; tui: string | null }> {
		const as = await this.#d.connect(b.sock);
		try {
			await as.request('thread/resume', { threadId, excludeTurns: true }, { timeoutMs: 30_000 });
		} finally {
			as.close();
		}
		await this.#d.request('terminal.label', { terminal: b.server, labels: { [L.thread]: threadId } });
		return { threadId, tui: await this.#tui(b, threadId, undefined, keep) };
	}

	async #tui(b: ManagedBinding, threadId: string, spaceId?: string, keep?: boolean): Promise<string | null> {
		const tuiLabels: Record<string, string> = {
			[L.id]: b.bindingId, [L.role]: 'tui', [L.scope]: b.scope, [L.thread]: threadId, [L.gen]: String(b.gen), [L.server]: b.server,
			...(spaceId ? { [SPACE_LABEL]: spaceId } : {}), ...(b.cos ? { [L.cos]: b.cos } : {}), ...(b.origin ? { [LABEL_ORIGIN]: b.origin } : {}),
		};
		// hc takes 1-32 of a-z 0-9 - _ (and refuses the rest, so the TUI would never come): the name given in
		// that form ("Gjetr chief" is gjetr-chief), else the folder and a short id.
		const folder = hcName(b.cwd.split('/').filter(Boolean).at(-1) ?? 'codex', 24) || 'codex';
		const base = (b.name && hcName(b.name, 32)) || `${folder}-${b.bindingId.slice(0, 4)}`;
		for (const name of [base, `${base.slice(0, 30)}-2`, `${base.slice(0, 30)}-3`]) {
			try {
				return addressOf(await this.#d.request('terminal.run', { argv: tuiArgv(b.bin, b.sock, threadId), cwd: b.cwd, name, labels: tuiLabels, ...(keep ? { keep: true } : {}) })) || null;
			} catch (e) {
				if ((e as { kind?: string }).kind !== 'name_taken') return null;
			}
		}
		return null;
	}

	/** term.stop for a managed agent: the TUI and the server both end. */
	async terminate(b: ManagedBinding): Promise<void> {
		if (b.tui) await this.#d.request('terminal.kill', { terminal: b.tui }).catch(() => {});
		await this.#d.request('terminal.kill', { terminal: b.server });
		// term.stop kill is kill, then remove (04 §4.6). rm waits for the end, so give it a moment.
		for (const t of [b.tui, b.server]) if (t) await this.#d.request('terminal.rm', { terminal: t }, { timeoutMs: 10_000 }).catch(() => {});
	}
}
