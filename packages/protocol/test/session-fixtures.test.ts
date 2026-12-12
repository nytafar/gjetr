// fixtures/session (design 05, 4.9): every snapshot and scripted message is valid protocol, the
// patches chain by rev and apply to what the snapshot holds, and the wire caps (4.7) hold.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyTurnPatch, utf8Length, WIRE_LIMITS, type Turn } from '@gjetr-live/conversation';
import { parseHostMessage, type SessionPatch, type SessionSnapshot } from '../src/index.ts';

const dir = join(import.meta.dirname, '../../../fixtures/session');
const cases = readdirSync(dir).filter((n) => existsSync(join(dir, n, 'open.json')));
const SPEC_CASES = ['claude-working', 'claude-question', 'claude-rotate', 'codex-approval', 'codex-first-message', 'codex-unconfirmed', 'long-500', 'oversized'];

it('has every case design 05 names', () => {
	expect(cases.sort()).toEqual([...SPEC_CASES].sort());
});

for (const name of cases) {
	describe(name, () => {
		const open = parseHostMessage(JSON.parse(readFileSync(join(dir, name, 'open.json'), 'utf8'))) as SessionSnapshot;
		const lines = readFileSync(join(dir, name, 'script.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { after: number; on?: string; msg: unknown });

		it('opens with a valid snapshot within the caps', () => {
			expect(open.t).toBe('session.snapshot');
			expect(utf8Length(JSON.stringify(open.turns))).toBeLessThanOrEqual(WIRE_LIMITS.snapshot);
			expect(utf8Length(JSON.stringify(open))).toBeLessThanOrEqual(WIRE_LIMITS.frame);
			for (const t of open.turns) expect(utf8Length(JSON.stringify(t)), t.id).toBeLessThanOrEqual(WIRE_LIMITS.turn);
		});

		it('scripts only valid host messages, with times', () => {
			for (const l of lines) {
				expect(l.after).toBeGreaterThanOrEqual(0);
				expect(parseHostMessage(l.msg)).not.toBeNull();
			}
		});

		it('chains patches by rev and applies them to the turns held', () => {
			// Timed lines, then each request's reactions, each from the state before it.
			const groups = new Map<string, typeof lines>();
			for (const l of lines) groups.set(l.on ?? '', [...(groups.get(l.on ?? '') ?? []), l]);
			for (const [, group] of groups) {
				let key = open.sessionKey;
				let rev = open.rev;
				let turns = new Map<string, Turn>(open.turns.map((t) => [t.id, t]));
				for (const l of group) {
					const m = l.msg as { t: string };
					if (m.t === 'session.snapshot') {
						const s = m as SessionSnapshot;
						expect(s.replaces).toBe(key);
						key = s.sessionKey;
						rev = s.rev;
						turns = new Map(s.turns.map((t) => [t.id, t]));
						continue;
					}
					if (m.t !== 'session.patch') continue;
					const p = m as SessionPatch;
					expect(p.sessionKey).toBe(key);
					expect(p.rev).toBe(rev + 1);
					rev = p.rev;
					for (const tp of p.turns ?? []) {
						const id = 'full' in tp ? tp.full.id : tp.id;
						const next = applyTurnPatch(turns.get(id), tp);
						expect(next, `patch for ${id}`).not.toBeNull();
						turns.set(id, next!);
					}
					for (const id of p.removed ?? []) turns.delete(id);
				}
			}
		});
	});
}
