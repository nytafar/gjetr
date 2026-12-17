import { describe, expect, it } from 'vitest';
import { DRAFT_KEPT_MS, DraftKeeper, type DraftHost, type DraftStorage } from './draft';

function memory(): DraftStorage & { map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (k) => map.get(k) ?? null,
		setItem: (k, v) => void map.set(k, v),
		removeItem: (k) => void map.delete(k),
	};
}

function box(initial = '') {
	let text = initial;
	return {
		set: (t: string) => (text = t),
		get text() {
			return text;
		},
		draft: () => (text === '' ? null : { text }),
		restoreDraft: (d: { text: string }) => (text = d.text),
	};
}

describe('the prompt box draft', () => {
	it('comes back on the next page for the same agent, and not for another', () => {
		const storage = memory();
		const first = box();
		const keeper = new DraftKeeper(storage, 't1rc', first, () => 1000);
		first.set('half a thought');
		keeper.save();

		const again = box();
		new DraftKeeper(storage, 't1rc', again, () => 2000).restore();
		expect(again.text).toBe('half a thought');

		const other = box();
		new DraftKeeper(storage, 't1rt', other, () => 2000).restore();
		expect(other.text).toBe('');
	});

	it('is gone once the box is emptied by a send', () => {
		const storage = memory();
		const b = box();
		const keeper = new DraftKeeper(storage, 'a', b);
		b.set('do the thing');
		keeper.save();
		b.set('');
		keeper.save();
		expect(storage.map.size).toBe(0);
		const next = box();
		new DraftKeeper(storage, 'a', next).restore();
		expect(next.text).toBe('');
	});

	it('drops a draft left too long', () => {
		const storage = memory();
		const b = box('old');
		new DraftKeeper(storage, 'a', b, () => 0).save();
		const next = box();
		new DraftKeeper(storage, 'a', next, () => DRAFT_KEPT_MS + 1).restore();
		expect(next.text).toBe('');
		expect(storage.map.size).toBe(0);
	});

	it('survives storage that refuses or holds junk', () => {
		const refusing: DraftStorage = {
			getItem: () => '{not json',
			setItem: () => {
				throw new Error('QuotaExceededError');
			},
			removeItem: () => {},
		};
		const b = box('text');
		const keeper = new DraftKeeper(refusing, 'a', b);
		expect(() => keeper.save()).not.toThrow();
		expect(() => keeper.restore()).not.toThrow();
		expect(b.text).toBe('text');
	});

	it('saves after typing and on the timer', () => {
		const storage = memory();
		const b = box();
		const listeners = new Map<string, () => void>();
		const timers: (() => void)[] = [];
		let tick: (() => void) | null = null;
		const host: DraftHost = {
			addEventListener: (type, l) => void listeners.set(type, l),
			setTimeout: (fn) => void timers.push(fn),
			setInterval: (fn) => void (tick = fn),
		};
		new DraftKeeper(storage, 'a', b).watch(host);
		b.set('typed');
		listeners.get('input')!();
		timers.shift()!();
		expect(JSON.parse(storage.map.get('gj-draft:a')!).text).toBe('typed');
		b.set('');
		tick!();
		expect(storage.map.has('gj-draft:a')).toBe(false);
	});
});
