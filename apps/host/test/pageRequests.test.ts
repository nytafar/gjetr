// A page request is named in more than one hand-kept list on its way to a handler (protocol 3's `PageRequest`,
// the features' `FEATURE_MESSAGE_TYPES`, the answers in `RepBodies`). This holds the exported lists to each other,
// so a request added to one and forgotten in another fails here, not as a request nobody answers.
import { describe, expect, it } from 'vitest';
import { FEATURE_MESSAGES } from '@gjetr/engine';
import { PageRequest, RepBodies } from '@gjetr/protocol/v3';

const kinds = (PageRequest.options as { shape: { t: { value: string } } }[]).map((o) => o.shape.t.value);

describe('page requests', () => {
	it('names each request once', () => {
		expect(new Set(kinds).size).toBe(kinds.length);
	});
	it('routes every request a page may make to the features, not the engine', () => {
		expect(kinds.filter((t) => !FEATURE_MESSAGES.has(t))).toEqual([]);
	});
	it('has an answer body only for requests a page may make', () => {
		expect(Object.keys(RepBodies).filter((t) => !kinds.includes(t))).toEqual([]);
	});
});
