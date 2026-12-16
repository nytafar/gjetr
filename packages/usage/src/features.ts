// The ledger behind the engine's Features port (design 10, 1.5): feature `usage`. A link that turned it on gets
// the whole state right after `welcome` and on every change, by the ledger's send rules. No client message.
import type { Features } from '@gjetr-live/engine';
import type { Usage } from './types.ts';

export function usageFeatures(usage: Pick<Usage, 'watch'>): Features {
	return {
		offered: () => ['usage'],
		open(link) {
			const stop = link.features.has('usage') ? usage.watch((body) => link.send({ t: 'usage', ...body })) : null;
			return {
				message() {},
				binary() {},
				close: () => stop?.(),
			};
		},
	};
}
