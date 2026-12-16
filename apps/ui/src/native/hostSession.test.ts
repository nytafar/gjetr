import { describe, expect, it } from 'vitest';
import { HostSession } from './hostSession';
import { frames, sessionCase, sessionCases } from './testing/fixtures';
import type { SessionPatch } from './bridge';

describe('HostSession over fixtures/session', () => {
	for (const name of sessionCases()) {
		it(`${name}: every scripted frame follows, timed and per request`, () => {
			const { open, script } = sessionCase(name);
			const groups = [undefined, ...new Set(script.map((l) => l.on).filter((o): o is string => !!o))];
			for (const on of groups) {
				const s = new HostSession();
				expect(s.apply(open)).toEqual({ reset: true, changed: [], removed: [] });
				for (const f of frames(script, on, { rev: open.rev, key: open.sessionKey })) {
					const change = s.apply(f);
					expect(change, `${name} ${on ?? 'timed'} ${f.t}`).not.toBe('resync');
					expect(s.view?.rev).toBe(f.t === 'session.page' ? s.view?.rev : f.rev);
				}
				// Oldest first, by n, whatever order the frames came in.
				const ns = s.view!.turns.map((t) => t.n);
				expect(ns).toEqual([...ns].sort((a, b) => a - b));
			}
		});
	}

	it('says which turns a patch changed, and keeps the others as they were', () => {
		const { open, script } = sessionCase('claude-working');
		const s = new HostSession();
		s.apply(open);
		const before = s.view!.turns;
		const [first, second] = frames(script, undefined, { rev: open.rev, key: open.sessionKey });
		expect(s.apply(first!)).toEqual({ reset: false, changed: ['u-c1-3'], removed: [] });
		expect(s.view!.turns.length).toBe(before.length);
		expect(s.view!.turns[0]).toBe(before[0]);
		const third = s.view!.turns.at(-1);
		expect(s.apply(second!)).toMatchObject({ changed: ['u-c1-3'] });
		expect(s.view!.turns.at(-1)).not.toBe(third);
	});

	it('asks for the session again on a rev hole, and drops patches until a snapshot', () => {
		const { open } = sessionCase('claude-working');
		const s = new HostSession();
		s.apply(open);
		const patch: SessionPatch = { v: 1, t: 'session.patch', sessionKey: open.sessionKey, rev: open.rev + 2 };
		// A patch the snapshot already holds is no hole.
		expect(s.apply({ ...patch, rev: open.rev })).toBeNull();
		expect(s.apply(patch)).toBe('resync');
		expect(s.apply({ ...patch, rev: open.rev + 1 })).toBeNull();
		expect(s.apply(open)).toMatchObject({ reset: false, changed: [] });
		expect(s.apply({ ...patch, rev: open.rev + 1, problem: 'gone' })).toMatchObject({ reset: false });
		expect(s.view!.problem).toBe('gone');
	});

	it('takes the same session again without a reset, drawing only what differs', () => {
		const { open } = sessionCase('claude-working');
		const s = new HostSession();
		s.apply(open);
		const kept = s.view!.turns[0];
		const again = structuredClone(open);
		again.turns[1] = { ...again.turns[1]!, live: !again.turns[1]!.live };
		expect(s.apply(again)).toEqual({ reset: false, changed: [again.turns[1]!.id], removed: [] });
		expect(s.view!.turns[0]).toBe(kept);
	});

	// The host opens a long transcript on its tail (the turns before it not yet counted), then sends the
	// session again once the whole file is read: the same key, the turns numbered from the file's start,
	// the turn the tail began inside replaced by the turn it really is.
	it('takes a tail snapshot and then the whole session for the same key', () => {
		const { open } = sessionCase('claude-working');
		const tail = structuredClone(open);
		tail.earlier = 'unknown';
		tail.turns = tail.turns.map((t, i) => ({ ...t, n: i + 1 }));
		tail.turns[0] = { ...tail.turns[0]!, id: 'tail-start', prompt: null };
		const s = new HostSession();
		expect(s.apply(tail)).toEqual({ reset: true, changed: [], removed: [] });
		expect(s.view!.earlier).toBe('unknown');
		const whole = structuredClone(open);
		whole.rev = tail.rev + 1;
		whole.earlier = 40;
		whole.turns = whole.turns.map((t, i) => ({ ...t, n: 41 + i }));
		const change = s.apply(whole);
		expect(change).toMatchObject({ reset: false, removed: ['tail-start'] });
		expect(s.view!.earlier).toBe(40);
		expect(s.view!.rev).toBe(whole.rev);
		expect(s.view!.turns.map((t) => t.id)).toEqual(whole.turns.map((t) => t.id));
		expect(s.view!.turns.map((t) => t.n)).toEqual(whole.turns.map((t) => t.n));
		// A patch after it follows the new rev.
		expect(s.apply({ v: 1, t: 'session.patch', sessionKey: open.sessionKey, rev: whole.rev + 1, earlier: 41 })).toMatchObject({ reset: false });
		expect(s.view!.earlier).toBe(41);
	});

	it('resets on a rotation (another session key)', () => {
		const { open, script } = sessionCase('claude-rotate');
		const s = new HostSession();
		s.apply(open);
		const [rotated] = frames(script, undefined, { rev: open.rev, key: open.sessionKey });
		expect(rotated!.t).toBe('session.snapshot');
		expect(s.apply(rotated!)).toMatchObject({ reset: true });
	});

	it('puts a page of earlier turns in front', () => {
		const { open } = sessionCase('long-500');
		const s = new HostSession();
		s.apply(open);
		const first = s.view!.turns[0]!;
		const older = { ...first, id: 'older', n: first.n - 1 };
		expect(s.apply({ v: 1, t: 'session.page', reqId: 'r', sessionKey: open.sessionKey, turns: [older], earlier: 479 })).toEqual({ reset: true, earlier: true, changed: [], removed: [] });
		expect(s.view!.turns[0]!.id).toBe('older');
		expect(s.view!.earlier).toBe(479);
	});
});
