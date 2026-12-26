// The ledger behind the engine's Features port (design 10, 1.5): a link gets
// the whole state right after `welcome` and on every change, by the ledger's send rules. No client message.
import type { Features } from '@gjetr/engine';
import type { Usage } from './types.ts';

export function usageFeatures(usage: Pick<Usage, 'watch'>): Features {
	return {
		open(link) {
			const stop = usage.watch((body) => link.send({ t: 'usage', ...body }));
			return {
				message() {},
				binary() {},
				close: () => stop(),
			};
		},
	};
}
