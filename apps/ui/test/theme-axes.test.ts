// What each theme value turns into on <html>, for the two times a page sets it: before the first paint (the
// script in the built page's head) and when the page's own script draws (lib.js `applyTheme`), from the address,
// what is remembered, and the app's prefs. Where the two differ, the case says both.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applySet, prefValue, setMessage } from '../src/shell/live.ts';
import type { PrefsMessage } from '../src/shell/bridge.ts';
import { applyThemeAttrs } from '../src/theme-attrs.js';

type Attrs = Record<string, string>;

/** Every value of every axis, as the app and the gallery write it; the first is the default, which leaves no attribute. */
const VALUES: Record<string, string[]> = {
	dens: ['standard', 'compact', 'airy'],
	shape: ['soft', 'square', 'crisp', 'round'],
	read: ['follow', 's', 'm', 'l'],
	display: ['screen', 'ink'],
	zen: ['off', 'on'],
	fontUi: ['geist', 'plex', 'work', 'space'],
	fontRead: ['ui', 'literata', 'newsreader'],
	fontMono: ['adwaita', 'iosevka'],
};

const dir = mkdtempSync(join(tmpdir(), 'gjetr-axes-'));
/** The first script of each page's head, by page, in the app's bundle and in the gallery. */
const heads = { app: new Map<string, string>(), gallery: new Map<string, string>() };
beforeAll(() => {
	for (const kind of ['app', 'gallery'] as const) {
		const out = join(dir, kind);
		execFileSync(process.execPath, [new URL('../build.mjs', import.meta.url).pathname, '--out', out, ...(kind === 'app' ? ['--app'] : [])], { stdio: 'pipe' });
		for (const f of readdirSync(out).filter((x) => x.endsWith('.html'))) heads[kind].set(f, /<script>([\s\S]*?)<\/script>/.exec(readFileSync(join(out, f), 'utf8'))![1]!);
	}
}, 60000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
	vi.unstubAllGlobals();
	vi.resetModules();
});

const storage = (kept: Attrs) => ({ getItem: (k: string) => kept[k.replace(/^gj\./, '')] ?? null, setItem: () => {} });

/** <html data-…> after the head's script, as the page is first painted. */
function painted(query: string, kept: Attrs = {}, kind: 'app' | 'gallery' = 'app'): Attrs {
	const dataset: Attrs = { theme: 'default', mode: 'dark' };
	runInNewContext(heads[kind].get('native.html')!, { document: { documentElement: { dataset } }, location: { search: `?${query}` }, localStorage: storage(kept), URLSearchParams });
	return { ...dataset };
}

/** The same <html> after the page's own script has set the theme; `prefs` as a page in the app has them. */
async function drawn(query: string, kept: Attrs = {}, prefs?: Partial<PrefsMessage>, phoneIsLight = false): Promise<Attrs> {
	const dataset = painted(query, kept);
	vi.stubGlobal('location', { search: `?${query}`, pathname: '/' });
	vi.stubGlobal('localStorage', storage(kept));
	vi.stubGlobal('matchMedia', () => ({ matches: phoneIsLight }));
	vi.stubGlobal('document', { documentElement: { dataset, style: {} }, body: { classList: { toggle() {} } }, querySelector: () => null });
	vi.resetModules();
	const lib = await import('../src/gallery/lib.js');
	if (prefs) lib.useLive({ prefs });
	lib.applyTheme();
	return { ...dataset };
}

const start = { theme: 'default', mode: 'dark' };

describe('the theme from a page’s address', () => {
	it('every page of a bundle has the same script, and it stands alone', () => {
		for (const pages of Object.values(heads)) {
			expect(new Set(pages.values()).size).toBe(1);
			expect([...pages.values()][0]).not.toMatch(/import|require/);
		}
		expect(heads.app.size).toBeGreaterThan(5);
	});

	it('every value of every axis is its attribute, and the default is none', async () => {
		for (const [name, values] of Object.entries(VALUES)) {
			for (const v of values) {
				const want = v === values[0] ? start : { ...start, [name]: v };
				expect(painted(`${name}=${v}`), `${name}=${v}`).toEqual(want);
				expect(await drawn(`${name}=${v}`), `${name}=${v}`).toEqual(want);
				expect(painted('', { [name]: v }), `remembered ${name}=${v}`).toEqual(want);
				expect(await drawn('', { [name]: v }), `remembered ${name}=${v}`).toEqual(want);
			}
		}
	});

	it('an unknown value is the default', async () => {
		for (const name of Object.keys(VALUES)) {
			for (const v of ['nope', 'auto', 'constructor', '1']) {
				expect(painted(`${name}=${v}`), `${name}=${v}`).toEqual(start);
				expect(await drawn(`${name}=${v}`), `${name}=${v}`).toEqual(start);
			}
		}
	});

	// [address, before the first paint, once the page draws (when it is not the same)]
	const CASES: [string, Attrs, Attrs?][] = [
		['', start],
		['theme=melange', { theme: 'melange', mode: 'dark' }],
		['theme=melange&mode=light', { theme: 'melange', mode: 'light' }],
		['theme=melange&mode=auto', { theme: 'melange', mode: 'dark' }],
		// A theme this page does not have keeps its name: the sheets have no block for it, so it looks like the default.
		['theme=from-a-newer-app&mode=light', { theme: 'from-a-newer-app', mode: 'light' }],
		['theme=constructor', { theme: 'constructor', mode: 'dark' }],
		['oled=1', { ...start, oled: '1' }],
		['oled=0', start],
		['oled=true', start, { ...start, oled: '1' }],
		// An app from before the display, zen and the fonts.
		['embed=1&live=1&theme=claude&mode=light&oled=0&dens=airy&shape=round&read=l', { embed: '1', theme: 'claude', mode: 'light', dens: 'airy', shape: 'round', read: 'l' }],
		// The theme attribute's two old values, and the gallery's own names.
		['theme=natt', start],
		['theme=dag', { theme: 'default', mode: 'light' }],
		['theme=dag&skin=claude', { theme: 'claude', mode: 'light' }],
		['skin=claude', { theme: 'claude', mode: 'dark' }],
		['theme=natt&mode=light', { theme: 'default', mode: 'light' }, start],
		['theme=dag&mode=dark', start, { theme: 'default', mode: 'light' }],
		['mode=light', { theme: 'default', mode: 'light' }, start],
		['theme=system', { theme: 'system', mode: 'dark' }, start],
		['fx=0', { ...start, fx: '0' }],
		['fx=1', start],
		['fx=2', start],
	];
	for (const [query, paint, page] of CASES) {
		it(`?${query}${page ? ' is one thing at first and another once the page draws' : ''}`, async () => {
			expect(painted(query)).toEqual(paint);
			expect(await drawn(query)).toEqual(page ?? paint);
		});
	}

	it('the gallery’s system is the phone’s mode once the page draws', async () => {
		expect(await drawn('theme=system', {}, undefined, true)).toEqual({ theme: 'default', mode: 'light' });
	});

	it('an empty value is what is remembered at first, and none once the page draws', async () => {
		expect(painted('dens=', { dens: 'airy' })).toEqual({ ...start, dens: 'airy' });
		expect(await drawn('dens=', { dens: 'airy' })).toEqual(start);
	});

	it('the address wins over what is remembered, and the mode is never remembered', async () => {
		const kept = { theme: 'melange', mode: 'light', dens: 'airy', oled: '1' };
		const want = { theme: 'melange', mode: 'dark', dens: 'compact' };
		expect(painted('dens=compact&oled=0', kept)).toEqual(want);
		expect(await drawn('dens=compact&oled=0', kept)).toEqual(want);
	});

	it('the lab’s alternatives are in the gallery’s script only', () => {
		expect(painted('alt=d&dial=tight', {}, 'gallery')).toEqual({ ...start, alt: 'd', dial: 'tight' });
		expect(painted('alt=d&dial=tight')).toEqual(start);
	});
});

describe('the theme from the app’s prefs', () => {
	const everything = 'theme=melange&mode=light&oled=1&fx=0&' + Object.entries(VALUES).map(([k, v]) => `${k}=${v[1]}`).join('&');

	it('every value of every axis is its attribute, over what the address said', async () => {
		for (const [name, values] of Object.entries(VALUES)) {
			for (const v of [...values, 'nope']) {
				const got = await drawn(everything, {}, { theme: 'claude', mode: 'dark', oled: false, [name]: v });
				expect(got, `${name}: ${v}`).toEqual({ theme: 'claude', mode: 'dark', fx: '0', ...(v === values[0] || v === 'nope' ? {} : { [name]: v }) });
			}
		}
	});

	it('what an older app leaves out is the default, but for the motion, which is not the app’s to say', async () => {
		expect(await drawn(everything, {}, {})).toEqual({ ...start, fx: '0' });
		expect(await drawn('', {}, { resolved: 'dag' })).toEqual({ theme: 'default', mode: 'light' });
		expect(await drawn('', {}, { oled: true })).toEqual({ ...start, oled: '1' });
	});
});

it('a choice left out leaves its attribute as it is', () => {
	const root = { dataset: { ...start, oled: '1', dens: 'airy', display: 'ink' } as Attrs };
	applyThemeAttrs(root as unknown as HTMLElement, { display: 'screen' });
	expect(root.dataset).toEqual({ ...start, oled: '1', dens: 'airy' });
});

describe('the settings behind the axes', () => {
	/** The setting, the attribute it decides, and what it takes. */
	const SETTINGS: [string, string, string[]][] = [
		['densityAxis', 'dens', ['auto', 'compact', 'standard', 'airy']],
		['shapeAxis', 'shape', ['auto', 'square', 'crisp', 'soft', 'round']],
		['displayAxis', 'display', ['auto', 'screen', 'ink']],
		['readingSize', 'read', ['follow', 's', 'm', 'l']],
		['zen', 'zen', ['off', 'on']],
		['fontUi', 'fontUi', VALUES.fontUi!],
		['fontRead', 'fontRead', VALUES.fontRead!],
		['fontMono', 'fontMono', VALUES.fontMono!],
	];

	it('the app gets a value it takes and no other, and the page applies it at once; auto waits for the app', () => {
		for (const [name, attr, takes] of SETTINGS) {
			for (const value of takes) {
				const m = setMessage(name, value)!;
				expect(m).toEqual({ v: 1, t: 'set', name, value });
				expect(applySet({ [attr]: 'before' } as unknown as PrefsMessage, m)).toEqual(value === 'auto' ? { [attr]: 'before', [name]: value } : { [name]: value, [attr]: value });
			}
			for (const value of ['nope', '', ...(takes.includes('auto') ? [] : ['auto'])]) expect(setMessage(name, value), `${name}=${value}`).toBeNull();
		}
		for (const name of ['theme', 'mode', 'oled', 'dens', 'shape', 'read', 'display', 'fx', 'constructor']) expect(setMessage(name, VALUES[name]?.[1] ?? 'x'), name).toBeNull();
	});

	it('a page reads the setting and what applies, and undefined for one the app does not send', () => {
		for (const [name, attr] of SETTINGS) {
			for (const key of [name, attr]) {
				expect(prefValue({ [key]: 'as sent' } as unknown as PrefsMessage, key)).toBe('as sent');
				expect(prefValue({} as PrefsMessage, key)).toBeUndefined();
			}
		}
		for (const name of ['fx', 'skin', 'constructor']) expect(prefValue({ [name]: 'x' } as unknown as PrefsMessage, name)).toBeUndefined();
	});
});

describe('fixtures/theme/query.json (shared with HybridLogicTest.kt and ThemeQueryTests.swift)', () => {
	it('names every key a page reads its theme from, so each app puts all of them in a page address', () => {
		const asked: string[] = [];
		const query = class {
			get(k: string) {
				asked.push(k);
				return null;
			}
		};
		runInNewContext(heads.app.get('native.html')!, { document: { documentElement: { dataset: {} } }, location: { search: '' }, localStorage: storage({}), URLSearchParams: query });
		const own = ['embed', 'skin', 'fx']; // the frame, and the gallery's own names
		expect(asked.filter((k) => !own.includes(k))).toEqual(JSON.parse(readFileSync(new URL('../../../fixtures/theme/query.json', import.meta.url), 'utf8')));
	});
});
