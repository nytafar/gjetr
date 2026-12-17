import { describe, expect, it } from 'vitest';
import { closeReason } from '../src/ws-host3.ts';

describe('closeReason', () => {
	it('fits WebSocket’s 123 bytes whatever the characters', () => {
		for (const why of ['plain', 'x'.repeat(300), 'ø'.repeat(100), '🙂'.repeat(80), `${'a'.repeat(60)}${'å'.repeat(60)}`]) {
			const out = closeReason(why);
			expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(123);
			expect(why.startsWith(out)).toBe(true);
		}
		expect(closeReason('auth timeout')).toBe('auth timeout');
	});
});
