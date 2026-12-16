// Line memory is a fold over the append-only log (design 02, B5). The seed is one background
// item (what was said, what the voice said, what is open), not the raw lines: replayed `user`
// items read as requests still to answer. Unheard results are not seeded (a seed is not spoken);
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
			case 'joined':
				// A request folded into a later one (design 09): its answer is that one's. A repeated
				// handoff has no delegation entry, so this is a no-op for it.
				if (e.delegationId) open.delete(e.delegationId);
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
 * The line's message log for `line.history`: what the user said, what the voice said, delegations and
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

/** The seed item stays this short, whatever the provider allows. */
export const SEED_MAX_CHARS = 1200;
/** Each quoted line is cut to this. */
const SEED_LINE_CHARS = 160;
/** Newest lines kept per part: what the user said, what the voice said, open requests. */
const SEED_LINES = { said: 4, heard: 3, open: 3 };

function clip(text: string): string {
	const t = text.replace(/\s+/g, ' ').trim();
	if (t.length <= SEED_LINE_CHARS) return t;
	const cut = t.slice(0, SEED_LINE_CHARS - 1);
	const space = cut.lastIndexOf(' ');
	return `${(space > SEED_LINE_CHARS / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * One developer item that reads as background, not as new requests (a raw old `user` item looks
 * like an unanswered request to the voice model): what the user said before, what the voice already
 * said, and what is still open. Short, oldest lines dropped first to fit; empty when there is nothing.
 */
export function buildSeed(memory: LineMemory, limits: { maxItems: number; maxTokens: number }): SeedItem[] {
	if (limits.maxItems < 1) return [];
	const newest = (role: 'user' | 'assistant', n: number) => memory.utterances.filter((u) => u.role === role).slice(-n).map((u) => clip(u.text));
	const parts = {
		said: newest('user', SEED_LINES.said),
		heard: newest('assistant', SEED_LINES.heard),
		open: memory.open.slice(-SEED_LINES.open).map((o) => clip(o.text)),
	};
	const quote = (lines: string[]) => lines.map((l) => `"${l}"`).join(' ');
	const render = () => [
		parts.said.length ? `From the previous call (background, not new requests): ${quote(parts.said)}` : '',
		parts.heard.length ? `Already said: ${quote(parts.heard)}` : '',
		parts.open.length ? `Still open: ${quote(parts.open)}` : '',
	].filter(Boolean).join('\n');
	let text = render();
	while (text && (text.length > SEED_MAX_CHARS || estimateTokens(text) > limits.maxTokens)) {
		const longest = (['said', 'heard', 'open'] as const).reduce((a, b) => (parts[b].length > parts[a].length ? b : a));
		parts[longest].shift();
		text = render();
	}
	return text ? [{ role: 'developer', text }] : [];
}
