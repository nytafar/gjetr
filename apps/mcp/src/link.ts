// The MCP server's one link to the host: protocol 3 on the host-local token, opened at the first call and again
// after it was lost, with a copy of the workspace kept up to date. It says whether a request may have reached
// the host, which is what every answer about a delivery rests on, and it never sends one twice.
import type { Clock, Machine, Space, Term } from '@gjetr/protocol';
import { WorkspacePatchBody, WorkspaceSnap, type PageRequest } from '@gjetr/protocol/v3';
import { wsConnect3, type Client3, type Got3, type Rep3 } from '@gjetr/transport';

/** The host could not be reached: the request never left. */
export class HostDown extends Error {
	override name = 'HostDown';
}
/** The request left, and no answer came. What the host did with it is not known. */
export class NoAnswer extends Error {
	override name = 'NoAnswer';
}

export interface Workspace {
	/** The host's own machine, as its rows name it (which need not be the name it goes by to its devices). */
	host: string;
	machines: Machine[];
	spaces: Space[];
	terms: Map<string, Term>;
	/** Requests are answered only by a tap in the app (the host's setting). */
	requireTap: boolean;
}

/** Longest wait for the host to welcome the link and show its workspace. */
const CONNECT_MS = 3000;

interface LinkOptions {
	endpoint: () => string;
	/** Its name to the host, and in the host's log. A second link under a name takes the place of the first. */
	device: string;
	clock: Clock;
	version: string;
}

interface Open {
	client: Client3;
	ws: Workspace;
}

export class HostLink {
	readonly #o: LinkOptions;
	#open: Open | null = null;
	/** The last connection made, shown its workspace or not. */
	#newest: Client3 | null = null;
	#opening: Promise<Open> | null = null;
	#watchers = new Set<() => void>();
	#closed = false;

	constructor(o: LinkOptions) {
		this.#o = o;
	}

	/** The workspace as it is now. Rejects with HostDown. */
	async workspace(): Promise<Workspace> {
		return (await this.#connected()).ws;
	}

	/** Rejects with HostDown when nothing was sent, with NoAnswer when it was and nothing came back. */
	async request(body: PageRequest, timeoutMs: number): Promise<Rep3> {
		const { client } = await this.#connected();
		try {
			return await client.request(body, Math.max(1, timeoutMs));
		} catch (e) {
			throw new NoAnswer(e instanceof Error ? e.message : String(e));
		}
	}

	/** Resolves true at the workspace's next change, false after `ms` without one (or when the link ends). */
	changed(ms: number): Promise<boolean> {
		return new Promise((resolve) => {
			const done = (v: boolean) => {
				cancel();
				this.#watchers.delete(on);
				resolve(v);
			};
			const on = () => done(true);
			const cancel = this.#o.clock.after(ms, () => done(false));
			this.#watchers.add(on);
		});
	}

	close(): void {
		this.#closed = true;
		this.#newest?.close('bye'); // also one that has not shown its workspace yet
		this.#open = null;
	}

	#connected(): Promise<Open> {
		if (this.#open) return Promise.resolve(this.#open);
		this.#opening ??= this.#connect().finally(() => (this.#opening = null));
		return this.#opening;
	}

	async #connect(): Promise<Open> {
		if (this.#closed) throw new HostDown('the MCP server is stopping');
		const { clock } = this.#o;
		let client: Client3;
		// The host says its settings right behind its welcome, before the client is in hand here.
		const early: Got3[] = [];
		let take = (m: Got3): void => void early.push(m);
		try {
			client = await wsConnect3(this.#o.endpoint(), {
				device: { kind: 'cli', name: this.#o.device },
				app: { name: 'gjetr-mcp', version: this.#o.version },
				caps: ['subs'],
				after: clock.after,
				timeoutMs: CONNECT_MS,
				onMessage: (m) => take(m),
			});
		} catch (e) {
			throw new HostDown(e instanceof Error ? e.message : String(e));
		}
		if (this.#closed) {
			client.close('bye');
			throw new HostDown('the MCP server is stopping');
		}
		this.#newest = client;
		return new Promise<Open>((resolve, reject) => {
			const fail = (why: string) => {
				cancel();
				client.close('bye');
				reject(new HostDown(why));
			};
			const cancel = clock.after(CONNECT_MS, () => fail('the host did not show its workspace in time'));
			const ws: Workspace = { host: client.welcome.host.name, machines: [], spaces: [], terms: new Map(), requireTap: false };
			const setMachines = (machines: Machine[]): void => {
				ws.machines = machines;
				ws.host = machines.find((m) => m.state === 'local')?.name ?? ws.host;
			};
			const open: Open = { client, ws };
			void client.closed.then((c) => {
				if (this.#open === open) this.#open = null;
				fail(`the link closed: ${c.code} ${c.reason}`);
			});
			take = ({ header, body }) => {
				if (header.t === 'host.settings') ws.requireTap = (body as { requireTap?: unknown } | undefined)?.requireTap === true;
				else if (header.t === 'sub.end') fail('the host has no terminals to show (is herdr-core installed there?)');
				else if (header.t === 'sub.snap') {
					const s = WorkspaceSnap.safeParse(body);
					if (!s.success) return fail('a workspace this server cannot read');
					setMachines(s.data.machines);
					ws.spaces = s.data.spaces;
					ws.terms = new Map(s.data.terms.map((t) => [t.addr, t]));
					cancel();
					if (!this.#closed) this.#open = open;
					resolve(open);
				} else if (header.t === 'sub.patch') {
					const p = WorkspacePatchBody.safeParse(body);
					if (!p.success) return client.close('unreadable'); // the next call opens a new one, whole
					for (const a of p.data.removed ?? []) ws.terms.delete(a);
					for (const t of p.data.terms ?? []) ws.terms.set(t.addr, t);
					if (p.data.machines) setMachines(p.data.machines);
					ws.spaces = p.data.spaces ?? ws.spaces;
				} else return;
				for (const w of [...this.#watchers]) w();
			};
			for (const m of early) take(m);
			client.sub(1, { kind: 'workspace' });
		});
	}
}
