// Line memory is a fold over the append-only log (design 02, B5). Seed rule from
// LiveBridge Call/Continuity.swift:16-19, 145-165 (MIT): open tasks first, then the newest
// lines that fit the provider's limits. Unheard results are not seeded (a seed is not spoken);
// the engine speaks them after connect.
import type { HistoryItem } from '@gjetr-live/protocol';
import type { LogEntry, SeedItem } from './ports.ts';

export interface LineMemory {
	utterances: Array<{ role: 'user' | 'assistant'; text: string; at: string }>;
	/** Delegations without a final result, oldest first. */
	open: Array<{ delegationId: string; text: string }>;
	/** Final results never spoken, oldest first. */
	unheard: Array<{ delegationId: string; text: string; status: string }>;
}

export function foldLine(entries: readonly LogEntry[]): LineMemory {
	const utterances: LineMemory['utterances'] = [];
	const open = new Map<string, string>();
	const results = new Map<string, { text: string; status: string }>();
	for (const e of entries) {
		switch (e.kind) {
			case 'utterance':
				if (e.role && e.text) utterances.push({ role: e.role, text: e.text, at: e.at });
				break;
			case 'delegation':
				if (e.delegationId && !results.has(e.delegationId)) open.set(e.delegationId, e.text ?? '');
				break;
			case 'result':
				if (e.delegationId) {
					open.delete(e.delegationId);
					results.set(e.delegationId, { text: e.text ?? '', status: e.status ?? 'ok' });
				}
				break;
			case 'said':
				if (e.delegationId) results.delete(e.delegationId);
				break;
			default:
				break;
		}
	}
	return {
		utterances,
		open: [...open].map(([delegationId, text]) => ({ delegationId, text })),
		unheard: [...results].map(([delegationId, r]) => ({ delegationId, ...r })),
	};
}

/**
 * The line's message log for `line.history`: what Lasse said, what the voice said, delegations and
 * results (unheard ones marked), oldest first, the newest `limit`. Partials, progress and call
 * bookkeeping are left out.
 */
export function historyItems(entries: readonly LogEntry[], limit: number): HistoryItem[] {
	const unheard = new Set(foldLine(entries).unheard.map((u) => u.delegationId));
	const items: HistoryItem[] = [];
	for (const e of entries) {
		switch (e.kind) {
			case 'utterance':
				if (e.role && e.text) items.push({ at: e.at, kind: e.role === 'user' ? 'said' : 'heard', text: e.text });
				break;
			case 'delegation':
				items.push({ at: e.at, kind: 'delegation', text: e.text ?? '', ...(e.delegationId ? { delegationId: e.delegationId } : {}) });
				break;
			case 'result':
				items.push({
					at: e.at, kind: 'result', text: e.text ?? '',
					...(e.delegationId ? { delegationId: e.delegationId } : {}),
					...(e.delegationId && unheard.has(e.delegationId) ? { unheard: true } : {}),
					...(e.outcome ? { outcome: e.outcome } : {}),
				});
				break;
			default:
				break;
		}
	}
	return items.slice(-limit);
}

/** Token estimate used by Codex for seed limits: (utf8 bytes + 3) / 4. */
export function estimateTokens(text: string): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c < 0x80) bytes += 1;
		else if (c < 0x800) bytes += 2;
		else if (c >= 0xd800 && c <= 0xdbff) {
			bytes += 4;
			i++;
		} else bytes += 3;
	}
	return Math.floor((bytes + 3) / 4);
}

export function buildSeed(memory: LineMemory, limits: { maxItems: number; maxTokens: number }): SeedItem[] {
	const head: SeedItem[] = memory.open.map((o) => ({ role: 'developer', text: `[OPPGAVE] ${o.text}` }));
	let items = 0;
	let tokens = 0;
	const fits = (it: SeedItem) => items + 1 <= limits.maxItems && tokens + estimateTokens(it.text) <= limits.maxTokens;
	const out: SeedItem[] = [];
	for (const it of head) {
		if (!fits(it)) break;
		out.push(it);
		items++;
		tokens += estimateTokens(it.text);
	}
	const tail: SeedItem[] = [];
	for (let i = memory.utterances.length - 1; i >= 0; i--) {
		const u = memory.utterances[i]!;
		const it: SeedItem = { role: u.role, text: u.text };
		if (!fits(it)) break;
		tail.push(it);
		items++;
		tokens += estimateTokens(it.text);
	}
	return [...out, ...tail.reverse()];
}
