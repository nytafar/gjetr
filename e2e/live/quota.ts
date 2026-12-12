// Reads the ChatGPT rate-limit window through a short-lived app-server, for the live tests' guard.
import { connectAppServer } from '@gjetr-live/codex';
import { stdioChannel } from '@gjetr-live/codex/appserver/node';

const clock = { now: () => Date.now(), after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); } };

export async function usedPercent(): Promise<number | null> {
	const as = await connectAppServer(() => stdioChannel(['codex', 'app-server']), { client: { name: 'gjetr_live_test', version: '0' }, clock });
	try {
		const r = await as.request<{ rateLimits?: { primary?: { usedPercent?: number } } }>('account/rateLimits/read', {}, { timeoutMs: 15_000 });
		return r.rateLimits?.primary?.usedPercent ?? null;
	} finally {
		as.close();
	}
}
