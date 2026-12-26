// Starting an agent, for a client that may ask twice: `start` starts the agent a request asks for, or finds the
// one an earlier try started, and says what is known. A client that gives a startId may ask again whenever it
// likes, also of a host that stopped in the middle: at most one agent is ever started for it, and when it is not
// known whether one was, the answer is `start-unknown` and nothing more is done.
//
// Inside: the folder looked up on its machine first, the labels hc keeps on the terminal, the note on disk just
// before hc is asked, what hc's errors prove, and the look at a terminal that ends at once.
import { createHash } from 'node:crypto';
import type { FeatureLink, FeatureMessage } from '@gjetr/engine';
import { machineOf, parseTerminal, type HerdrState, type HerdrTerminal } from '@gjetr/herdr';
import { firstLine } from '@gjetr/conversation';
import type { Clock, HostBody } from '@gjetr/protocol';
import type { AgentReceipt } from '@gjetr/protocol/v3';
import { agentArgv, type Permissions, type StartOptions } from './agentArgv.ts';
import type { Ended } from './ended.ts';
import { folderNamed, isFolderName, lookAtFolder, type Trust } from './folders.ts';
import { nothingStarted } from './hcErrors.ts';
import { LABEL_ORIGIN, NOT_CONFIRMED, readBindings, REMOTE_CODEX, SPACE_LABEL, type ManagedBinding, type ManagedCodex } from './managed.ts';

/** The `startId` a terminal was started for, and what was asked then. */
const LABEL_START = 'gjetr.start';
const LABEL_START_WHAT = 'gjetr.start.what';
/** How long a terminal just started is watched for ending at once, before the start is answered. */
const LOOK_MS = 1500;

export type StartRequest = Omit<Extract<FeatureMessage, { t: 'term.start' }>, 'v' | 't' | 'reqId'>;
/** The agent, started now or `again` found. */
export type Started = Omit<Extract<HostBody, { t: 'term.started' }>, 't' | 'reqId' | 'lineId'>;
/** Why there is none, or (`start-unknown`) none that is known of. `folders`: the ones to choose from. */
export interface NotStarted {
	code: 'unsupported' | 'unavailable' | 'no-folder' | 'ambiguous-folder' | 'prompt-id-used' | 'start-unknown';
	message: string;
	folders?: string[];
}

/** The device that asks. */
type Asker = Pick<FeatureLink['device'], 'kind' | 'name'>;

export interface Starts {
	start(m: StartRequest, by: Asker): Promise<Started | NotStarted>;
}

/** The first message of a start, which is a prompt like any other: its promptId is the startId, when there is one. */
export interface FirstMessages {
	/** Whether a prompt with this id was taken on that is not these words. */
	isAnother(promptId: string, text: string | undefined): boolean;
	/** Sends it to a managed Codex once its server listens, or not again when it was sent. Answers in time, with what is known. */
	send(to: ManagedBinding, promptId: string, text: string, by: string): Promise<AgentReceipt>;
	/** It went to the agent at `addr` with the program's own words. */
	went(addr: string, promptId: string, text: string): AgentReceipt;
	/** What is known of one whose agent, last at `addr`, is not there to ask. */
	known(addr: string, promptId: string): AgentReceipt;
}

/** The starts asked for with a startId, on disk. */
export interface StartNotes {
	/** `addr`: the terminal hc answered with; absent while, or when, it is not known whether it started. */
	start(startId: string): { what: string; addr?: string } | undefined;
	/** hc is about to be asked for it. Throws when that cannot be written down: then it must not be. */
	beginStart(startId: string, what: string): void;
	/** The terminal it gave, or was found to have given. */
	startGave(startId: string, what: string, addr: string): void;
	/** Nothing was started: the same startId may start it. */
	dropStart(startId: string): void;
}

export interface StartsDeps {
	herdr: HerdrState;
	request: <T = unknown>(method: string, params?: Record<string, unknown>, opts?: { timeoutMs?: number }) => Promise<T>;
	clock: Clock;
	/** The name of the host's own machine. */
	hostId: string;
	managed: Pick<ManagedCodex, 'start'>;
	notes: StartNotes;
	firstMessages: FirstMessages;
	/** Terminals known to have ended, also those hc's state no longer holds. */
	ended: Pick<Ended, 'has' | 'add'>;
	/** How an agent started for this origin asks for permission: the host's own setting. Left out: as it does itself. */
	permissions?: ((origin: string | undefined) => Permissions | undefined) | undefined;
	log: (level: 'info' | 'warn', msg: string) => void;
}

/** A start with what the host makes of its request. */
interface Ask {
	m: StartRequest;
	/** What it asks for, in a few characters: the same startId for something else is another start. */
	what: string;
	/** Another machine than the host's own. */
	machine: string | null;
	options: StartOptions;
	promptId: string;
	prompt: string | undefined;
	by: string;
}

/** hc gave it a terminal: now, or `again` at an earlier try. */
interface StartedStand {
	is: 'started';
	addr: string;
	again: boolean;
	state: 'running' | 'ended' | 'unknown';
	binding: ManagedBinding | null;
	trust?: Trust;
	message?: AgentReceipt;
}

/**
 * Where a start stands: what is known of its terminal. With a startId the ledger holds the same on disk (no note,
 * a note, a note with an address), so a host that stops at any point knows at the next try what this one did.
 */
type Stand =
	/** hc was never asked to run it, or proved that it did not. */
	| { is: 'new' }
	/** hc was asked, and it is not known what came of it. */
	| { is: 'asked'; why: string }
	| StartedStand
	/** Its startId is another start's. */
	| { is: 'another' };

const whatOf = ({ machine, cwd, agent, spaceId, name, prompt, model, effort, origin }: StartRequest): string =>
	createHash('sha256').update(JSON.stringify([machine, cwd, agent, spaceId, name, prompt, model, effort, origin])).digest('hex').slice(0, 16);

const whyOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const no = (code: NotStarted['code'], message: string, folders?: string[]): NotStarted => ({ code, message, ...(folders ? { folders } : {}) });
const maybe = (why: string): NotStarted => no('start-unknown', `${why.replace(/\.$/, '')}. It may have started; nothing more was done. The same startId finds it once hc lists it, and never starts another.`);

export function createStarts(d: StartsDeps): Starts {
	/** Starts under way, by startId. */
	const underWay = new Map<string, { what: string; done: Promise<unknown> }>();
	let seq = 0;

	function askOf(m: StartRequest, by: string): Ask {
		const shell = m.agent === 'shell';
		const permissions = shell ? undefined : d.permissions?.(m.origin);
		return {
			m, by, what: whatOf(m),
			// The phone names the host's own machine too: that is this machine, not another one.
			machine: m.machine && m.machine !== d.hostId ? m.machine : null,
			options: { ...(m.model ? { model: m.model } : {}), ...(m.effort ? { effort: m.effort } : {}), ...(permissions ? { permissions } : {}) },
			promptId: m.startId ?? `start-${d.clock.now().toString(36)}-${++seq}`,
			prompt: shell ? undefined : m.prompt,
		};
	}

	/**
	 * The terminal a startId started, asked of hc: its labels outlive the host. Finished ones count, but for a
	 * Codex server that got no thread and is not `noted` (its start was taken back). None is not "never
	 * started": hc leaves out a machine that is slow to answer.
	 */
	async function listed(startId: string, machine: string | null, noted: boolean): Promise<HerdrTerminal | undefined> {
		const r = await d.request<{ terminals?: unknown[] } | null>('terminal.list', { all: true, labels: { [LABEL_START]: startId } });
		const all = (Array.isArray(r?.terminals) ? r.terminals : []).map(parseTerminal).filter((t): t is HerdrTerminal => t?.labels[LABEL_START] === startId && machineOf(t.address) === machine);
		return all.find((t) => t.state === 'live') ?? all.find((t) => noted || !t.labels['gjetr.codex'] || t.labels['gjetr.codex.thread']);
	}

	/** Where an earlier try of the same start left it. */
	async function lookBack({ m: { startId }, what, machine }: Ask): Promise<Stand> {
		if (startId === undefined) return { is: 'new' };
		const note = d.notes.start(startId);
		if (note && note.what !== what) return { is: 'another' };
		let found: HerdrTerminal | undefined;
		try {
			found = await listed(startId, machine, !!note);
		} catch (e) {
			if (!note) throw e;
			if (!note.addr) return { is: 'asked', why: whyOf(e) };
		}
		if (found && found.labels[LABEL_START_WHAT] !== what) return { is: 'another' };
		const addr = found?.address ?? note?.addr;
		if (!addr) return note ? { is: 'asked', why: 'An earlier try was not answered, and hc does not list its terminal' } : { is: 'new' };
		const t = found ?? d.herdr.terminal(addr);
		const state = t?.state === 'live' ? 'running' : t || d.ended.has(addr) ? 'ended' : 'unknown';
		if (state === 'ended') d.ended.add(addr);
		return { is: 'started', addr, again: true, state, binding: (t && readBindings([t]).get(t.labels['gjetr.codex'] ?? '')) ?? null };
	}

	/** The folder to start in. A machine that does not say is left to say no to the start itself. */
	async function folderFor({ m, machine }: Ask): Promise<{ cwd: string; trust?: Trust } | NotStarted> {
		const on = machine ?? d.hostId;
		// A client without a startId is from before names were looked up: its folder is a path, as it was.
		const named = m.startId !== undefined && isFolderName(m.cwd) ? folderNamed(m.cwd, foldersOn(machine)) : { folder: m.cwd };
		if ('code' in named) {
			return no(named.code, named.code === 'no-folder' ? `No folder called ${m.cwd} is known on ${on}. Nothing was started; give its path.` : `${named.folders.length} folders are called ${m.cwd} on ${on}. Nothing was started; give the path of one.`, named.folders);
		}
		const look = await lookAtFolder(d.request, named.folder, m.agent, machine ? { on: machine } : {});
		if (look?.cwd === null) return no('no-folder', `There is no folder ${named.folder} on ${on}. Nothing was started.`);
		return { cwd: look?.cwd ?? named.folder, ...(m.agent === 'claude' ? { trust: look?.trust ?? 'unknown' } : {}) };
	}

	/** The folders the host knows on a machine: where its terminals are, and on this one Herdr's spaces. */
	function foldersOn(machine: string | null): string[] {
		return [...d.herdr.terminals().filter((t) => machineOf(t.address) === machine).map((t) => t.cwd), ...(machine === null ? d.herdr.spaces().map((x) => x.folder) : [])];
	}

	/** Has hc run it. Throws when nothing was started, and whenever it fails for a client that gave no startId to ask again with. */
	async function launch({ m, what, machine, options, prompt }: Ask, { cwd, trust }: { cwd: string; trust?: Trust }): Promise<Exclude<Stand, { is: 'new' }>> {
		const { startId, agent, spaceId } = m;
		const name = m.name ? { name: m.name } : {};
		const labels = { ...(m.origin ? { [LABEL_ORIGIN]: m.origin } : {}), ...(startId ? { [LABEL_START]: startId, [LABEL_START_WHAT]: what } : {}) };
		let asked = false;
		/** Called just before hc is asked, and not before: until then nothing can have started. The note goes first, so that a start that may have run is not run again. */
		const running = (): void => {
			if (startId) d.notes.beginStart(startId, what);
			asked = true;
		};
		try {
			let addr: unknown;
			let binding: ManagedBinding | null = null;
			if (agent === 'codex') ({ addr, binding } = await d.managed.start({ cwd, ...(spaceId ? { spaceId } : {}), ...name, labels, options, running }));
			else {
				const all = { ...(spaceId ? { [SPACE_LABEL]: spaceId } : {}), ...labels };
				running();
				addr = (await d.request<{ address?: unknown } | null>('terminal.run', { argv: agentArgv(agent, options, prompt), cwd, ...name, ...(Object.keys(all).length ? { labels: all } : {}), ...(machine ? { on: machine } : {}) }))?.address;
			}
			if (typeof addr !== 'string' || !addr) throw new Error('hc answered without a terminal address');
			return { is: 'started', addr, again: false, state: 'running', binding, ...(trust ? { trust } : {}) };
		} catch (e) {
			if (!startId || !asked) throw e;
			if (!nothingStarted(e)) return { is: 'asked', why: whyOf(e) };
			d.notes.dropStart(startId);
			throw e;
		}
	}

	/** Whether a terminal just started ends within LOOK_MS (a flag it does not know, no login). Its agent reporting is answer enough. */
	async function endsAtOnce(addr: string): Promise<boolean> {
		const over = (): boolean => d.herdr.terminal(addr)?.state === 'finished';
		const known = (): boolean => over() || !!d.herdr.terminal(addr)?.status;
		if (known()) return over();
		await new Promise<void>((resolve) => {
			const done = (): void => {
				cancel();
				off();
				resolve();
			};
			const cancel = d.clock.after(LOOK_MS, done);
			const off = d.herdr.watch(() => {
				if (known()) done();
			});
		});
		return over();
	}

	/** What is known of a started terminal and of its first message, once each has had its moment. */
	async function settle({ m: { startId, agent }, what, promptId, prompt, by }: Ask, t: StartedStand): Promise<StartedStand | NotStarted> {
		if (startId) d.notes.startGave(startId, what, t.addr);
		const { binding } = t;
		let { addr, state } = t;
		let message: AgentReceipt | undefined;
		if (prompt !== undefined && binding) {
			message = await d.firstMessages.send(binding, promptId, prompt, by);
			if (message.reason === NOT_CONFIRMED) {
				// Its server is taken away again, and the thread never had a turn.
				if (startId) d.notes.dropStart(startId);
				return no('unavailable', NOT_CONFIRMED);
			}
			({ addr } = message);
		} else {
			if (startId && !t.again && (await endsAtOnce(addr))) state = 'ended';
			if (prompt !== undefined && agent === 'claude') message = d.firstMessages.went(addr, promptId, prompt);
			else if (prompt !== undefined && agent === 'codex') message = d.firstMessages.known(addr, promptId);
		}
		return { ...t, addr, state: d.ended.has(addr) ? 'ended' : state, ...(message ? { message } : {}) };
	}

	async function carryOut(a: Ask): Promise<StartedStand | NotStarted> {
		const { m } = a;
		if (m.agent === 'shell' && (m.model || m.effort)) return no('unsupported', 'A shell takes no model or effort.');
		if (m.agent === 'codex' && a.machine) return no('unavailable', REMOTE_CODEX);
		let stand: Stand = { is: 'new' };
		try {
			stand = await lookBack(a);
			if (stand.is === 'new') {
				const folder = await folderFor(a);
				if ('code' in folder) return folder;
				stand = await launch(a, folder);
			}
			if (stand.is === 'another') return no('prompt-id-used', 'This startId was used for another start.');
			return stand.is === 'started' ? await settle(a, stand) : maybe(stand.why);
		} catch (e) {
			// Started now, it is not said not to be.
			return m.startId && stand.is === 'started' && !stand.again ? maybe(whyOf(e)) : no('unavailable', whyOf(e));
		}
	}

	const wanted = (m: StartRequest): string =>
		`${m.agent} in ${m.cwd}${m.machine ? ` on ${m.machine}` : ''}${m.origin ? ` (${m.origin})` : ''}${m.prompt ? `, ${m.prompt.length} characters, "${firstLine(m.prompt, 80)}"` : ''}`;
	const said = (r: StartedStand | NotStarted, { promptId, options: { permissions } }: Ask): string => {
		if ('code' in r) return `${r.code === 'start-unknown' ? 'may have started' : `not started (${r.code})`}: ${r.message}`;
		return `${r.again ? 'already ' : ''}${r.addr}${r.state === 'running' ? '' : ` (${r.state})`}${r.trust && r.trust !== 'trusted' ? `, folder ${r.trust}` : ''}${permissions && !r.again ? (permissions === 'skip' ? ', without permission prompts' : ', permissions auto') : ''}${r.message ? `, message ${promptId} ${r.message.state}` : ''}`;
	};

	async function once(m: StartRequest, by: Asker): Promise<Started | NotStarted> {
		const a = askOf(m, by.name);
		const r = await carryOut(a);
		d.log('info', `session: ${by.kind} ${by.name} starts ${wanted(m)}: ${said(r, a)}`);
		if ('code' in r) return r;
		const { addr, again, state, trust, message } = r;
		return { addr, ...(again ? { again } : {}), ...(m.startId ? { state } : {}), ...(trust ? { trust } : {}), ...(message ? { message } : {}) };
	}

	return {
		async start(m, by) {
			const { startId } = m;
			if (startId === undefined) return once(m, by);
			const what = whatOf(m);
			const now = underWay.get(startId);
			if ((now && now.what !== what) || d.firstMessages.isAnother(startId, m.prompt)) return no('prompt-id-used', 'This startId was used for another start or prompt.');
			// Taken on before anything is waited for: the same start asked for now waits its turn, and finds the terminal.
			const run = (now?.done ?? Promise.resolve()).then(() => once(m, by));
			const mine = { what, done: run.catch(() => {}) };
			underWay.set(startId, mine);
			try {
				return await run;
			} finally {
				if (underWay.get(startId) === mine) underWay.delete(startId);
			}
		},
	};
}
