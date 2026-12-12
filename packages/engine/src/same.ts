// When two texts count as the same: a request handed off again, or an answer the voice has
// already said. Deliberately strict, so that a genuinely new request is never merged.

/** Lower case, letters and digits only, single spaces. Two handoffs are the same request when this is equal. */
export function normaliseRequest(text: string): string {
	return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Share of words two texts have in common (Dice) at which they say the same thing. */
const NEARLY_SAME = 0.8;

/** The same answer in nearly the same words: word overlap (Dice) of at least 0.8. */
export function nearlySame(a: string, b: string): boolean {
	const wa = new Set(normaliseRequest(a).split(' ').filter(Boolean));
	const wb = new Set(normaliseRequest(b).split(' ').filter(Boolean));
	if (wa.size === 0 || wb.size === 0) return false;
	let shared = 0;
	for (const w of wa) if (wb.has(w)) shared++;
	return (2 * shared) / (wa.size + wb.size) >= NEARLY_SAME;
}
