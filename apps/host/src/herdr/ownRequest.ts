// One hc call on a connection of its own, so it can be called off. hc holds a `terminal.send` back while a person
// is typing or has a draft in the input (up to a minute), and drops it when its caller goes: closing the
// connection is the one way to take it back.
import type { Clock } from '@gjetr/protocol';
import { hcClient, type HcSpawn } from '@gjetr/hc';

export interface OwnRequest {
	answer: Promise<unknown>;
	/** Closes the connection: what hc has not typed yet, it does not type. */
	cancel(): void;
}

export function ownRequest(o: { spawn: HcSpawn; clock: Clock; method: string; params: Record<string, unknown>; timeoutMs: number }): OwnRequest {
	const hc = hcClient({ spawn: o.spawn, clock: o.clock });
	let over = false;
	const answer = new Promise<unknown>((resolve, reject) => {
		const off = hc.onState((s) => {
			if (s === 'open') {
				off();
				hc.request(o.method, o.params, { timeoutMs: o.timeoutMs }).then(resolve, reject);
			} else if (s !== 'connecting') {
				off();
				reject(new Error('herdr-core did not answer'));
			}
		});
	}).finally(() => cancel());
	const cancel = (): void => {
		if (over) return;
		over = true;
		hc.close();
	};
	return { answer, cancel };
}
