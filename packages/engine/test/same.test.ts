import { describe, expect, it } from 'vitest';
import { nearlySame, normaliseRequest } from '../src/same.ts';

describe('normaliseRequest', () => {
	it('ignores case, punctuation and spacing', () => {
		expect(normaliseRequest('. Ja, vi  sjekker økta!')).toBe(normaliseRequest('ja vi sjekker Økta'));
	});
	it('keeps different words apart', () => {
		expect(normaliseRequest('sjekk økta')).not.toBe(normaliseRequest('start økta'));
	});
});

describe('nearlySame', () => {
	it('is true for the same sentence with small differences', () => {
		expect(nearlySame('Testene er grønne, alle sammen.', 'testene er grønne alle sammen!')).toBe(true);
		expect(nearlySame('Økta venter på at telefonen kobles til igjen før kopieringen kan fortsette.', 'Økta venter på at telefonen kobles til igjen, før kopieringen fortsetter.')).toBe(true);
	});
	it('is false for a different answer', () => {
		expect(nearlySame('Testene er grønne.', 'Testene er røde.')).toBe(false);
		expect(nearlySame('Klarsignal er sendt.', 'Økta venter på at telefonen kobles til igjen.')).toBe(false);
		expect(nearlySame('', '')).toBe(false);
	});
});
