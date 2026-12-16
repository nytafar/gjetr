// Opaque account ids: FNV-1a, 64 bits, as 16 hex digits. Plain arithmetic, so the core package needs no
// crypto module. With a few dozen accounts a collision is not a concern.
import type { Identity, Provider } from './types.ts';

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;
const utf8 = new TextEncoder();

export function fnv1a64(text: string): string {
	let h = OFFSET;
	for (const b of utf8.encode(text)) h = ((h ^ BigInt(b)) * PRIME) & MASK;
	return h.toString(16).padStart(16, '0');
}

/** The same for one (provider, account, organisation) on every host and after every restart. An absent org is ''. */
export function accountId(identity: Identity): string {
	return fnv1a64(`${identity.provider}|${identity.user}|${identity.org ?? ''}`);
}

/** A sighting without a proven identity: its own account under (source, local), never equal to a proven one. */
export function unprovenId(source: string, provider: Provider, local: string): string {
	return fnv1a64(`unproven|${source}|${provider}|${local}`);
}
