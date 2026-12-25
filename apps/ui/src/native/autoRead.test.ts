import { describe, expect, it } from 'vitest';
import { ACTIVE_TTS_KEY, ANSWER_RETRY_MS, autoRead, readingQueue, readOthers, rememberSpeakers, TTS_PROFILES_KEY, watchAutoRead } from './autoRead';

const store = (init: Record<string, string> = {}) => {
	const m = new Map(Object.entries(init));
	return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe('reading answers aloud by themselves', () => {
	it('is off unless open or all was chosen', () => {
		expect(autoRead(store())).toBe('off');
		expect(autoRead(store({ 'gj-auto-read': 'open' }))).toBe('open');
		expect(autoRead(store({ 'gj-auto-read': 'bogus' }))).toBe('off');
	});

	it("keeps the host's voices for the settings page and picks the first when none is chosen", () => {
		const s = store();
		const speech = { profiles: [{ id: 'nb', kind: 'stt' }, { id: 'tts-iselin', kind: 'tts', label: 'Iselin' }, { id: 'tts-eleven', kind: 'tts' }] };
		expect(rememberSpeakers(s, speech)).toEqual([{ id: 'tts-iselin', label: 'Iselin' }, { id: 'tts-eleven', label: 'tts-eleven' }]);
		expect(JSON.parse(s.m.get(TTS_PROFILES_KEY)!)).toHaveLength(2);
		expect(s.m.get(ACTIVE_TTS_KEY)).toBe('tts-iselin');
		expect(JSON.parse(s.m.get('gj-stt-profiles')!)).toEqual([{ id: 'nb', label: 'nb' }]);
		s.setItem(ACTIVE_TTS_KEY, 'tts-eleven');
		rememberSpeakers(s, speech);
		expect(s.m.get(ACTIVE_TTS_KEY)).toBe('tts-eleven');
	});

	it("presses the turn's own play button when it ends, and not otherwise", () => {
		const pressed: string[] = [];
		const button = (id: string) => ({ click: () => pressed.push(id) });
		const buttons = ['a', 'b'].map(button);
		const root = { querySelectorAll: (q: string) => (q === '[aria-label="Read aloud"]' ? buttons : []) } as unknown as HTMLElement;
		let status = 'idle';
		let mode: 'off' | 'open' | 'all' = 'open';
		const listeners = new Set<() => void>();
		const set = (s: string) => {
			status = s;
			for (const l of listeners) l();
		};
		watchAutoRead({ status: () => status, on: (l) => (listeners.add(l), () => listeners.delete(l)), root, mode: () => mode, later: (fn) => fn() });
		set('done');
		expect(pressed).toEqual([]);
		set('working');
		set('blocked');
		expect(pressed).toEqual([]);
		set('working');
		buttons.push(button('c'));
		set('done');
		expect(pressed).toEqual(['c']);
		// A turn that ends without an answer of its own: the older one is not read again.
		set('working');
		set('done');
		expect(pressed).toEqual(['c']);
		mode = 'off';
		set('working');
		buttons.push(button('d'));
		set('idle');
		expect(pressed).toEqual(['c']);
	});

	it('knows the last answer when the next turn begins before that answer is drawn', () => {
		const pressed: string[] = [];
		const button = (id: string) => ({ click: () => pressed.push(id) });
		const buttons = [button('a')];
		const root = { querySelectorAll: () => buttons } as unknown as HTMLElement;
		let status = 'working';
		let listener = () => {};
		const waits: Array<() => void> = [];
		let undrawn: Array<ReturnType<typeof button>> = [];
		const set = (s: string) => {
			status = s;
			listener();
		};
		const draw = () => void buttons.push(...undrawn.splice(0));
		watchAutoRead({ status: () => status, on: (l) => ((listener = l), () => {}), root, mode: () => 'open', draw, later: (fn) => waits.push(fn) });
		undrawn = [button('b')];
		set('blocked');
		set('working');
		// This turn ends without an answer of its own: b, from before it, is not read.
		set('done');
		draw(); // the frame comes, and only then the wait is over
		waits.forEach((run) => run());
		expect(pressed).toEqual([]);
	});

	it('reads one after another: a reading waits for the one before it to end', () => {
		const reader = { reading: false, listeners: new Set<() => void>(), onChange(l: () => void) { this.listeners.add(l); return () => this.listeners.delete(l); } };
		const queue = readingQueue(reader);
		const started: string[] = [];
		queue(() => (started.push('own'), (reader.reading = true)));
		queue(() => started.push('other'));
		expect(started).toEqual(['own']);
		reader.reading = false;
		for (const l of reader.listeners) l();
		expect(started).toEqual(['own', 'other']);
	});
});

describe("other agents' answers, when every agent is read", () => {
	it('reads each with its name, one after another, and nothing unless all is chosen', async () => {
		const read: string[] = [];
		const listeners = new Set<() => void>();
		const reader = {
			reading: false,
			toggle(src: { markdown(): string }) {
				read.push(src.markdown());
				this.reading = true;
			},
			onChange: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
		};
		let mode: 'off' | 'open' | 'all' = 'all';
		const done = readOthers({ mode: () => mode, answer: async (addr) => (addr === 't9' ? null : `answer of ${addr}`), reader });
		done('t1', 'alpha');
		done('t2', 'beta');
		done('t9', 'empty');
		await new Promise((r) => setTimeout(r, 0));
		expect(read).toEqual(['alpha:\n\nanswer of t1']);
		reader.reading = false;
		for (const l of listeners) l();
		expect(read).toEqual(['alpha:\n\nanswer of t1', 'beta:\n\nanswer of t2']);
		mode = 'open';
		reader.reading = false;
		done('t3', 'gamma');
		await new Promise((r) => setTimeout(r, 0));
		expect(read).toHaveLength(2);
	});

	it('asks again a short while when the answer is not written yet, and stops for a newer end', async () => {
		const read: string[] = [];
		const reader = { reading: false, toggle: (src: { markdown(): string }) => void read.push(src.markdown()), onChange: () => () => undefined };
		const timers: Array<{ fn: () => void; ms: number }> = [];
		const flush = async () => {
			for (const t of timers.splice(0)) t.fn();
			await new Promise((r) => setTimeout(r, 0));
		};
		let answers: Record<string, Array<string | null>> = { t1: [null, 'late answer'] };
		const asked: string[] = [];
		const done = readOthers({
			mode: () => 'all',
			answer: async (addr) => (asked.push(addr), answers[addr]?.shift() ?? null),
			reader,
			queue: (start) => start(),
			later: (fn, ms) => void timers.push({ fn, ms }),
		});
		done('t1', 'alpha');
		await new Promise((r) => setTimeout(r, 0));
		expect(read).toEqual([]);
		expect(timers.map((t) => t.ms)).toEqual([ANSWER_RETRY_MS[0]]);
		await flush();
		expect(read).toEqual(['alpha:\n\nlate answer']);

		// Never written: asked once and then as often as there are waits, then left.
		asked.length = 0;
		done('t2', 'beta');
		for (let i = 0; i < 5; i++) await flush();
		expect(asked).toEqual(Array(1 + ANSWER_RETRY_MS.length).fill('t2'));
		expect(read).toHaveLength(1);

		// A newer end of the same agent's turn: the older one's ask stops, the newer one is read once.
		answers = { t3: [null, 'second'] };
		done('t3', 'gamma');
		await new Promise((r) => setTimeout(r, 0));
		done('t3', 'gamma');
		for (let i = 0; i < 5; i++) await flush();
		expect(read).toEqual(['alpha:\n\nlate answer', 'gamma:\n\nsecond']);
	});
});
