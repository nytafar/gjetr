// What the wire cannot bring about: a send that throws. Every agent answers with a receipt instead, so the
// rule for one that does not is held on the ledger itself. The rest is in prompts.test.ts and agentSend.test.ts.
import { describe, expect, it } from 'vitest';
import { fakeClock } from '@gjetr/protocol';
import { SendLedger } from '../src/session/ledger.ts';
import { EMPTY_MARK } from '../src/session/since.ts';

describe('a claimed send that throws', () => {
	const p = { promptId: 'p1', agent: 't3', addr: 't3', text: 'deploy' };
	const broken = async () => {
		throw new Error('broken');
	};

	it.each([
		['typed nothing before the prompt was handed over', () => broken, 'refused'],
		['may have typed it after', (l: SendLedger) => () => l.handOver(p, EMPTY_MARK, broken).then(() => {}), 'unconfirmed'],
	] as const)('%s', async (_, send, state) => {
		const ledger = new SendLedger({ clock: fakeClock(0) });
		const run = ledger.claim(p, send(ledger));
		expect(ledger.underWay('p1')).toBe(run);
		await run;
		expect(ledger.get('p1')).toMatchObject({ state, error: 'broken' });
		expect(ledger.underWay('p1')).toBeUndefined();
	});
});
