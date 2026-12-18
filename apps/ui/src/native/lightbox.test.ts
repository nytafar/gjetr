import { describe, expect, it } from 'vitest';
import type { ImageEntry, Turn } from '@plugin/native/conversation';
import { imageUrl, placeOf, sessionImages } from './lightbox';

const image = (record: string, index = 0): ImageEntry => ({ kind: 'image', id: `${record}#${index}`, record, index, mediaType: 'image/png' });
const turn = (id: string, entries: Turn['entries']): Turn => ({ id, prompt: id, entries, headings: [] }) as unknown as Turn;

describe('the image viewer (ADR-0018)', () => {
	it('names an image by a URL on the page’s origin, every part encoded', () => {
		expect(imageUrl('/home/u/.claude/projects/x/7f.jsonl', image('r 1/2', 3))).toBe('/gjetr-image/%2Fhome%2Fu%2F.claude%2Fprojects%2Fx%2F7f.jsonl/r%201%2F2/3');
		expect(imageUrl('', image('r1'))).toBeNull();
		expect(imageUrl('k', { ...image('r1'), record: '' })).toBeNull();
	});

	it('goes through every image of the turns, in reading order, once each', () => {
		const a = image('a');
		const b = image('b');
		const c = image('c', 1);
		const turns = [
			turn('u1', [a, { kind: 'text', messageId: 'm1', text: 'x' }]),
			turn('u2', [{ kind: 'text', messageId: 'm2', text: 'y' }, b, c, b, { ...image('none'), record: '' }]),
		];
		expect(sessionImages(turns).map((e) => e.id)).toEqual(['a#0', 'b#0', 'c#1']);
		expect(placeOf(sessionImages(turns), c)).toBe(2);
		expect(placeOf(sessionImages(turns), image('gone'))).toBe(0);
	});
});
