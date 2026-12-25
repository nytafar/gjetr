import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyThemeAttrs, THEME_QUERY, themeChoicesFromQuery } from './theme-attrs.js';

const root = () => ({ dataset: {} as Record<string, string> }) as unknown as HTMLElement;

describe('the font attributes', () => {
	it('are set for a choice that is not the default, and cleared for the default or an unknown one', () => {
		const r = root();
		applyThemeAttrs(r, { fontUi: 'space', fontRead: 'newsreader', fontMono: 'iosevka' });
		expect(r.dataset).toMatchObject({ fontUi: 'space', fontRead: 'newsreader', fontMono: 'iosevka' });
		applyThemeAttrs(r, { fontUi: 'geist', fontRead: 'ui', fontMono: 'nope' });
		expect(r.dataset).toEqual({});
	});

	it('a font left out leaves its attribute as it is', () => {
		const r = root();
		applyThemeAttrs(r, { fontMono: 'iosevka' });
		applyThemeAttrs(r, { dens: 'airy' });
		expect(r.dataset).toEqual({ fontMono: 'iosevka', dens: 'airy' });
	});

	it('come from the address by the pref names, not the lab’s ui, mono and prose', () => {
		expect(themeChoicesFromQuery('?theme=melange&fontUi=plex&fontRead=literata&fontMono=iosevka&ui=inter&prose=source')).toEqual({ theme: 'melange', fontUi: 'plex', fontRead: 'literata', fontMono: 'iosevka' });
	});
});

describe('the display attribute (ADR-0020)', () => {
	it('is set for ink and cleared for a screen, which is the default', () => {
		const r = root();
		applyThemeAttrs(r, { display: 'ink' });
		expect(r.dataset).toEqual({ display: 'ink' });
		applyThemeAttrs(r, { display: 'screen' });
		expect(r.dataset).toEqual({});
	});

	it('comes from the address', () => {
		expect(themeChoicesFromQuery('?display=ink')).toEqual({ display: 'ink' });
	});
});

describe('the zen attribute', () => {
	it('is set when zen is on and cleared when it is off, which is the default', () => {
		const r = root();
		applyThemeAttrs(r, { zen: 'on' });
		expect(r.dataset).toEqual({ zen: 'on' });
		applyThemeAttrs(r, { zen: 'off' });
		expect(r.dataset).toEqual({});
	});

	it('comes from the address, beside the display it does not depend on', () => {
		expect(themeChoicesFromQuery('?display=ink&zen=on')).toEqual({ display: 'ink', zen: 'on' });
	});
});

describe('fixtures/theme/query.json (shared with HybridLogicTest.kt and ThemeQueryTests.swift)', () => {
	it('names every key a page reads its theme from, so each app puts all of them in a page address', () => {
		const keys = JSON.parse(readFileSync(new URL('../../../fixtures/theme/query.json', import.meta.url), 'utf8'));
		expect(keys).toEqual([...THEME_QUERY]);
	});
});
