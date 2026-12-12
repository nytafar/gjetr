// The host's view of herdr (design 04, 5): one hc connection, one event subscription, the
// herdr-app document and the machine list, all kept in one HerdrState. Everything else reads the
// state: the workspace feed, the hc lines (targets-hc), the seen writer, the terminal relay.
import type { Clock } from '@gjetr-live/protocol';
import { hcClient, type HcClient, type HcSpawn } from '@gjetr-live/hc';
import { HERDR_APP_DOC, HerdrState } from '@gjetr-live/herdr';

export interface HerdrHub {
	readonly hc: HcClient;
	readonly state: HerdrState;
	close(): void;
}

/** Machine states have no events: they are listed again this often. */
export const MACHINES_EVERY_MS = 30_000;

export function startHerdr(opts: {
	spawn: HcSpawn;
	clock: Clock;
	argv?: readonly string[];
	log?: (level: 'info' | 'warn', msg: string) => void;
}): HerdrHub {
	const { clock } = opts;
	const log = opts.log ?? (() => {});
	const hc = hcClient({ spawn: opts.spawn, clock, ...(opts.argv ? { argv: opts.argv } : {}), log });
	const state = new HerdrState();
	let closed = false;
	let docRead = 0;

	// Reads after subscribing, after `missed` and after a doc event (README "Documents"): the
	// latest read wins, an older answer arriving late is dropped.
	function readDoc(): void {
		const n = ++docRead;
		hc.request<{ value?: unknown }>('doc.get', { name: HERDR_APP_DOC })
			.then((r) => {
				if (!closed && n === docRead) state.apply({ kind: 'doc', value: r?.value ?? null });
			})
			.catch((e: unknown) => log('warn', `doc.get ${HERDR_APP_DOC}: ${String(e)}`));
	}

	function readMachines(): void {
		hc.request<{ machines?: unknown[] }>('terminal.list', {})
			.then((r) => {
				if (!closed) state.apply({ kind: 'machines', machines: Array.isArray(r?.machines) ? r.machines : [] });
			})
			.catch((e: unknown) => log('warn', `terminal.list: ${String(e)}`));
	}

	hc.subscribe({}, {
		snapshot(seq, terminals) {
			state.apply({ kind: 'snapshot', seq, terminals });
			readDoc();
			readMachines();
		},
		missed(seq, terminals) {
			state.apply({ kind: 'missed', seq, terminals });
			readDoc();
			readMachines();
		},
		event(ev) {
			if (ev.type === 'doc') {
				const name = (ev.data as { name?: unknown } | null)?.name;
				if (name === HERDR_APP_DOC && !ev.machine) readDoc();
				return;
			}
			state.apply({ kind: 'event', event: ev });
		},
	});

	let cancel = clock.after(MACHINES_EVERY_MS, function again() {
		if (closed) return;
		if (hc.state === 'open') readMachines();
		cancel = clock.after(MACHINES_EVERY_MS, again);
	});

	return {
		hc,
		state,
		close() {
			closed = true;
			cancel();
			hc.close();
		},
	};
}
