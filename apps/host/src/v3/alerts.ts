// The alert set (design 11, section 6): what is true now, from the workspace, as alerts with ids made from
// what they are about, so the same alert keeps its id across a reconnect and a host restart. Pure.
//
// The device's v1 rules (`notify/AlertRules.kt`) compared one workspace with the one before. Here the set
// is a state and the device diffs ids, so:
// - a blocked agent's alert is a permission, a question (`request.kind` question) or an error (hc says
//   error), as `AlertRules.kindOf` has it; a plan is a permission, as there;
// - done is in the set from hc's status change for DONE_KEEP_MS: a turn marked unread later has none, and
//   one marked unread sooner has the id the device has shown;
// - a machine is in the set while it is unreachable.
import type { Machine, Term } from '@gjetr-live/protocol';
import type { Alert, AlertsBody } from '@gjetr-live/protocol/v3';

/** How long a finished turn stays in the set (provisional, design 11). */
export const DONE_KEEP_MS = 10 * 60_000;

export interface AlertInput {
	terms: readonly Term[];
	machines: readonly Machine[];
}

const ms = (iso: string | undefined): number | null => {
	if (!iso) return null;
	const n = Date.parse(iso);
	return Number.isFinite(n) ? n : null;
};

function facts(t: Term) {
	return {
		addr: t.addr,
		machine: t.machine,
		...(t.agent ? { agent: t.agent } : {}),
		name: (t.name || t.title || t.addr).slice(0, 300),
		...(t.where ? { where: t.where.slice(0, 300) } : {}),
		...(t.lineId ? { lineId: t.lineId } : {}),
		...(t.parent ? { parent: t.parent } : {}),
	};
}

/**
 * The alert set at `now`, and when it next changes by itself (a done alert ages out), if ever. `firstSeen`
 * keeps when an alert without hc's time (a machine down) was first in the set, so its `at` stays put.
 */
export function alertSet(w: AlertInput, now: number, firstSeen: Map<string, number> = new Map()): { body: AlertsBody; nextChange: number | null } {
	const alerts: Alert[] = [];
	let needs = 0;
	let done = 0;
	let working = 0;
	let nextChange: number | null = null;
	for (const t of w.terms) {
		if (!t.isAgent) continue;
		const since = ms(t.statusAt);
		const at = t.statusAt ?? '';
		if (t.attention === 'working') working++;
		if (t.attention === 'done') {
			done++;
			if (since !== null && now - since < DONE_KEEP_MS) {
				alerts.push({ id: `d:${t.addr}:${t.turn}`, kind: 'done', at, ...facts(t), turnId: String(t.turn) });
				const ends = since + DONE_KEEP_MS;
				if (nextChange === null || ends < nextChange) nextChange = ends;
			}
		}
		if (t.attention !== 'blocked') continue;
		needs++;
		const r = t.request;
		if (t.status?.state === 'error') {
			alerts.push({ id: `e:${t.addr}:${t.turn}`, kind: 'error', at, ...facts(t), ...(t.status.msg ? { message: t.status.msg.slice(0, 400) } : {}) });
		} else if (r?.kind === 'question') {
			alerts.push({ id: `q:${t.addr}:${r.id}`, kind: 'question', at, ...facts(t), request: { id: r.id, kind: r.kind, summary: r.summary, decidable: r.decidable } });
		} else if (r) {
			alerts.push({
				id: `p:${t.addr}:${r.id}`, kind: 'permission', at, ...facts(t),
				request: { id: r.id, kind: r.kind, summary: r.summary, decidable: r.decidable },
				actions: r.decidable ? ['approve', 'deny'] : [],
			});
		} else {
			// Nobody has its session open, so the request is not known: hc's block is the alert.
			alerts.push({ id: `p:${t.addr}:${t.turn}:${since ?? 0}`, kind: 'permission', at, ...facts(t), actions: [] });
		}
	}
	for (const m of w.machines) {
		if (m.state !== 'unreachable') continue;
		alerts.push({ id: `m:${m.name}`, kind: 'machine-down', at: '', machine: m.name, ...(m.why ? { why: m.why.slice(0, 400) } : {}) });
	}
	const ids = new Set(alerts.map((a) => a.id));
	for (const id of [...firstSeen.keys()]) if (!ids.has(id)) firstSeen.delete(id);
	for (const a of alerts) {
		if (a.at) continue;
		if (!firstSeen.has(a.id)) firstSeen.set(a.id, now);
		a.at = new Date(firstSeen.get(a.id)!).toISOString();
	}
	return {
		body: { alerts: alerts.slice(0, 200), summary: { needs, done, working, machines: w.machines.map((m) => ({ name: m.name, state: m.state })) } },
		nextChange,
	};
}
