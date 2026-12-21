import { describe, expect, it } from 'vitest';
import { placeAmong } from './place';

describe('the reader’s place when the session is drawn again in order', () => {
	const tops = () => [-300, 40, 500];
	it('is the turn they are on, while it stays', () => {
		expect(placeAmong({ turnId: 'b', offset: -10 }, ['a', 'b'], ['x', 'a', 'b'], tops)).toEqual({ turnId: 'b', offset: -10 });
	});
	it('is the first after it that stays, when theirs goes', () => {
		expect(placeAmong({ turnId: 'cut', offset: -300 }, ['cut', 'gone', 'last'], ['a', 'b', 'last'], tops)).toEqual({ turnId: 'last', offset: 500 });
	});
	it('is nowhere at the end, and in a session with none of the turns after it', () => {
		expect(placeAmong(null, ['a'], ['a'], tops)).toBeNull();
		expect(placeAmong({ turnId: 'a', offset: 0 }, ['a', 'b'], ['x'], tops)).toBeNull();
	});
});
