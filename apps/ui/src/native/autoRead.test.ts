import { describe, expect, it } from 'vitest';
import { ACTIVE_TTS_KEY, autoRead, rememberSpeakers, TTS_PROFILES_KEY, watchAutoRead } from './autoRead';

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
		s.setItem(ACTIVE_TTS_KEY, 'tts-eleven');
		rememberSpeakers(s, speech);
		expect(s.m.get(ACTIVE_TTS_KEY)).toBe('tts-eleven');
	});

	it("presses the last answer's play button when a turn ends, and not otherwise", () => {
		const pressed: string[] = [];
		const buttons = ['a', 'b'].map((id) => ({ click: () => pressed.push(id) }));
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
		set('done');
		expect(pressed).toEqual(['b']);
		mode = 'off';
		set('working');
		set('idle');
		expect(pressed).toEqual(['b']);
	});
});
