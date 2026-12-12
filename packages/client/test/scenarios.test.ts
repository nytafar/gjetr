// Runs fixtures/client-scenarios against the TS CallClient (format: fixtures/client-scenarios/README.md).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeClock, type HostMessage, type MediaState } from '@gjetr-live/protocol';
import { describe, expect, it } from 'vitest';
import { createCallClient } from '../src/index.ts';
import { FAKE_OFFER_SDP, fakeConnector, fakeMediaPeer, type FakeMediaPeer } from '../src/testing/index.ts';

const dir = join(import.meta.dirname, '../../../fixtures/client-scenarios');
type Step = { out?: unknown; in?: unknown; do?: Record<string, unknown>; state?: unknown };

const settle = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};

class Bindings {
	callId: string | null = null;
	/** Replaces placeholders in a value going into the client. */
	fill(v: unknown): unknown {
		if (v === '$callId') {
			if (!this.callId) throw new Error('$callId used before it was bound');
			return this.callId;
		}
		if (v === '$offer') return FAKE_OFFER_SDP;
		if (Array.isArray(v)) return v.map((x) => this.fill(x));
		if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.fill(x)]));
		return v;
	}
	/** Exact match with placeholders (for `out`). */
	match(expected: unknown, actual: unknown, path: string): void {
		if (expected === '$any') return;
		if (expected === '$offer') return void expect(actual, path).toBe(FAKE_OFFER_SDP);
		if (expected === '$callId') {
			expect(typeof actual, path).toBe('string');
			if (this.callId === null) this.callId = actual as string;
			return void expect(actual, path).toBe(this.callId);
		}
		if (Array.isArray(expected)) {
			expect(Array.isArray(actual), path).toBe(true);
			expect((actual as unknown[]).length, `${path}.length`).toBe(expected.length);
			expected.forEach((e, i) => this.match(e, (actual as unknown[])[i], `${path}[${i}]`));
			return;
		}
		if (expected && typeof expected === 'object') {
			expect(actual && typeof actual === 'object', path).toBe(true);
			const a = actual as Record<string, unknown>;
			expect(Object.keys(a).sort(), `${path} keys`).toEqual(Object.keys(expected).sort());
			for (const [k, e] of Object.entries(expected)) this.match(e, a[k], `${path}.${k}`);
			return;
		}
		expect(actual, path).toEqual(expected);
	}
	/** Subset match (for `state`). */
	subset(expected: unknown, actual: unknown, path: string): void {
		if (expected === '$any') return;
		if (expected === '$callId') return void expect(actual, path).toBe(this.callId);
		if (expected === null) return void expect(actual, path).toBeNull();
		if (Array.isArray(expected)) {
			expect(Array.isArray(actual), path).toBe(true);
			expect((actual as unknown[]).length, `${path}.length`).toBe(expected.length);
			expected.forEach((e, i) => this.subset(e, (actual as unknown[])[i], `${path}[${i}]`));
			return;
		}
		if (typeof expected === 'object') {
			expect(actual && typeof actual === 'object', `${path} is an object`).toBe(true);
			for (const [k, e] of Object.entries(expected as object)) this.subset(e, (actual as Record<string, unknown>)[k], `${path}.${k}`);
			return;
		}
		expect(actual, path).toEqual(expected);
	}
}

describe('client scenarios', () => {
	for (const file of readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()) {
		it(file, async () => {
			const steps = readFileSync(join(dir, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Step);
			const clock = fakeClock(Date.parse('2026-12-12T10:00:00Z'));
			const conn = fakeConnector();
			const peers: FakeMediaPeer[] = [];
			const client = createCallClient({
				endpoint: 'ws://test#t', device: { kind: 'phone', name: 'test' }, connect: conn.connect,
				media: () => { const p = fakeMediaPeer(); peers.push(p); return p; },
				clock, app: { name: 'test', version: '0' },
			});
			const b = new Bindings();
			let consumed = 0;
			await settle();
			for (const [i, step] of steps.entries()) {
				const where = `${file}:${i + 1}`;
				if (step.out !== undefined) {
					const actual = conn.sent[consumed];
					expect(actual, `${where} expected a sent message`).toBeDefined();
					b.match(step.out, actual, where);
					consumed++;
				} else if (step.in !== undefined) {
					conn.deliver(b.fill(step.in) as HostMessage);
				} else if (step.do) {
					const d = step.do;
					if ('dial' in d) void client.dial(d.dial as string);
					else if ('hangUp' in d) void client.hangUp();
					else if ('mute' in d) client.setMuted(d.mute as boolean);
					else if ('hold' in d) client.setHeld(d.hold as boolean);
					else if ('markHeard' in d) { const h = d.markHeard as { line: string; delegationIds: string[] }; void client.markHeard(h.line, h.delegationIds); }
					else if ('sendText' in d) { const s = d.sendText as { line: string; text: string }; void client.sendText(s.line, s.text); }
					else if ('media' in d) peers.at(-1)!.emit(d.media as MediaState);
					else if ('link' in d) { if (d.link === 'down') conn.drop(); else conn.up = true; }
					else if ('advance' in d) clock.advance(d.advance as number);
					else throw new Error(`${where}: unknown do ${JSON.stringify(d)}`);
				} else if (step.state !== undefined) {
					b.subset(step.state, client.state, `${where} state`);
				}
				await settle();
			}
			expect(conn.sent.slice(consumed), `${file}: unconsumed sent messages`).toEqual([]);
			client.dispose();
		});
	}
});
