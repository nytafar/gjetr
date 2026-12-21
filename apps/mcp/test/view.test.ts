import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeClock, type Term } from '@gjetr/protocol';
import type { AgentPage } from '@gjetr/protocol/v3';
import { describe, expect, it } from 'vitest';
import type { Workspace } from '../src/link.ts';
import { Starts } from '../src/starts.ts';
import { decisionsOf, findSession, foldersLike, lastingOf, nearFolders, oneLine, requestOf, turnOf, whyNot, type Card } from '../src/view.ts';

const term = (addr: string, o: Partial<Term> = {}): Term => ({ addr, machine: addr.includes('/') ? addr.split('/')[0]! : 'box', isAgent: true, session: 'claude-code', cwd: '/w', ...o }) as Term;
const ws = (...terms: Term[]): Workspace => ({ host: 'box', machines: [{ name: 'box', state: 'local' }, { name: 'mac', state: 'connected' }] as never, spaces: [], terms: new Map(terms.map((t) => [t.addr, t])), requireTap: false });

describe('findSession', () => {
	const addr = (w: Workspace, q: string) => {
		const f = findSession(w, q);
		return f.ok ? f.addr : f.reason;
	};
	it('takes an id before a name, a name as written before one in another case, and a bare address last', () => {
		const w = ws(term('t1', { name: 'box/t2' }), term('t2', { name: 'Api' }), term('t3', { name: 'api' }), term('mac/t1', { name: 'T3' }));
		expect(addr(w, 'box/t2')).toBe('t2');
		expect(addr(w, 'api')).toBe('t3');
		expect(addr(w, 'API')).toBe('ambiguous_session');
		expect(addr(w, 't3')).toBe('mac/t1');
		expect(addr(w, 't1')).toBe('t1');
		expect(addr(w, 'mac/t1')).toBe('mac/t1');
	});
	it('leaves an id it does not see to the host, which knows where an agent went', () => {
		expect(findSession(ws(), 'box/t9')).toEqual({ ok: true, addr: 't9' });
		expect(findSession(ws(), 'mac/t9')).toEqual({ ok: true, addr: 'mac/t9' });
		// hc counts on with letters after the first digit.
		expect(findSession(ws(), 'box/t1y7')).toEqual({ ok: true, addr: 't1y7' });
		expect(findSession(ws(), 'mac/t1bc')).toEqual({ ok: true, addr: 'mac/t1bc' });
		const down = { ...ws(), machines: [{ name: 'box', state: 'local' }, { name: 'mac', state: 'unreachable' }] as never };
		expect(findSession(down, 'mac/t1y7')).toMatchObject({ reason: 'machine_unreachable' });
		expect(findSession(ws(), 'mac/tests')).toMatchObject({ reason: 'unknown_session' });
	});
});

describe('a turn', () => {
	type Turn = AgentPage['turns'][number];
	const text = (t: string, phase?: string) => ({ kind: 'text', text: t, ...(phase ? { phase } : {}) }) as never;
	const tool = { kind: 'tool' } as never;
	const turn = (entries: unknown[], o: Partial<Turn> = {}): Turn => ({ id: 'a', n: 1, prompt: 'p', live: false, entries, ...o }) as Turn;
	it('has the text after the last tool call as its reply, and Codex\'s final one', () => {
		expect(turnOf(turn([text('first'), tool, text('one'), text('two')]), 'claude-code' as never).reply).toBe('one\n\ntwo');
		expect(turnOf(turn([text('first'), tool]), 'claude-code' as never).reply).toBe('first');
		expect(turnOf(turn([text('the answer', 'final'), text('a note')]), 'codex').reply).toBe('the answer');
	});
	it('counts what the host had cut too', () => {
		expect(turnOf(turn([], { prompt: 'x'.repeat(2010), cuts: [{ path: ['prompt'], omitted: 90 }] } as never), 'codex').cut).toEqual({ prompt_chars_left_out: 100 });
	});
});

describe('a request', () => {
	const card = (decisions: string[], o: object = {}): Card => ({ kind: 'codex-command', id: 'r', command: 'npm test', cwd: '/w', decisions, state: 'open', answerable: { voice: true, now: 'yes' }, ...o }) as never;
	it('offers what the agent does', () => {
		expect(decisionsOf(card(['accept', 'cancel']))).toEqual(['approve', 'deny']);
		expect(decisionsOf(card(['accept', 'acceptForSession', 'decline']))).toEqual(['approve', 'approve_always', 'deny']);
		expect(lastingOf(card(['acceptForSession']))).toBe('The same request for the rest of this session');
	});
	it('says why it cannot be answered from here', () => {
		expect(whyNot(card(['accept']), false)).toBeNull();
		expect(whyNot(card(['accept']), true)?.reason).toBe('tap_required');
		expect(whyNot(card(['accept'], { state: 'sent' }), false)?.reason).toBe('already_answered');
		expect(requestOf(card(['accept'], { command: 'x'.repeat(20_000) }), false)).toMatchObject({ cut: true, answerable: true });
	});
});

describe('folders', () => {
	const known = [{ machine: 'box', folder: '/home/user/code/importer' }, { machine: 'mac', folder: '/Users/user/Api' }];
	it('are found by name, by path, and from home', () => {
		expect(foldersLike(known, 'api')).toEqual([known[1]]);
		expect(foldersLike(known, '~/code/importer/')).toEqual([known[0]]);
		expect(nearFolders(known, 'importr')).toEqual([known[0]]);
		expect(nearFolders(known, 'something-else')).toEqual([]);
	});
});

it('keeps control characters out of a line', () => expect(oneLine('a\n\u001b[31mb‮c', 20)).toBe('a [31mb c'));

describe('the list of starts', () => {
	const start = (startId: string, at: number) => ({ startId, at: new Date(at).toISOString(), settled: false, machine: 'box', cwd: '/w', agent: 'claude' as const });
	it('keeps a start it knows the end of for ten minutes, and one it does not for a day', () => {
		const clock = fakeClock(1e12);
		const s = new Starts(join(mkdtempSync(join(tmpdir(), 'gjetr-starts-')), 'a', 's.json'), clock);
		s.put(['a'], start('1', clock.now()));
		s.put(['b', 'c'], start('2', clock.now()));
		s.settle('1');
		clock.advance(11 * 60_000);
		expect([s.find('a'), s.find('x', 'c')?.startId]).toEqual([undefined, '2']);
		s.forget('2');
		expect(s.find('b', 'c')).toBeUndefined();
	});
	it('sets a damaged file aside with a word about it, and does not take one it cannot read for an empty one', () => {
		const path = join(mkdtempSync(join(tmpdir(), 'gjetr-starts-')), 's.json');
		writeFileSync(path, '{"v":');
		const said: string[] = [];
		expect(new Starts(path, fakeClock(), (m) => void said.push(m)).find('a')).toBeUndefined();
		expect(readFileSync(`${path}.bad`, 'utf8')).toBe('{"v":');
		expect(said).toEqual([expect.stringContaining(path)]);
		mkdirSync(path);
		expect(() => new Starts(path, fakeClock()).find('a')).toThrow();
	});
});
