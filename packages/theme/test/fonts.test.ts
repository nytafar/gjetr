import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitFontsCss } from '../src/emit.ts';
import { FONT_CHOICES, FONT_DEFAULTS, FONTS, fontFamily, fontPick, READ_SAME } from '../src/fonts.ts';

const dir = join(import.meta.dirname, '../fonts');
const sha = (file: string): string => createHash('sha256').update(readFileSync(join(dir, file))).digest('hex');

describe('the font table', () => {
	it('offers the three settings with their options, the default first', () => {
		expect(FONT_CHOICES.ui.map((c) => c.name)).toEqual(['Geist', 'IBM Plex Sans', 'Work Sans', 'Space Grotesk']);
		expect(FONT_CHOICES.read.map((c) => c.name)).toEqual(['Same as UI', 'Literata', 'Newsreader']);
		expect(FONT_CHOICES.mono.map((c) => c.name)).toEqual(['Adwaita Mono', 'Iosevka']);
		expect(FONT_DEFAULTS).toEqual({ ui: 'geist', read: READ_SAME, mono: 'adwaita' });
	});

	it('takes a choice of the role, and the default for anything else', () => {
		expect(fontPick('ui', 'space')).toBe('space');
		expect(fontPick('ui', 'iosevka')).toBe('geist');
		expect(fontPick('read', 'ui')).toBe('ui');
		expect(fontPick('mono', undefined)).toBe('adwaita');
		expect(fontFamily('read', READ_SAME)).toBeNull();
	});

	it('pins the original of every face it cut down, and cuts no font whose licence reserves its name', () => {
		// Whole: the symbols, and a family whose licence reserves its name (a cut font is a modified version).
		const reserved = (f: { licence: { file: string } }): boolean => /with Reserved Font Name/.test(readFileSync(join(dir, f.licence.file), 'utf8'));
		for (const f of FONTS.filter((x) => x.role !== 'symbols')) {
			for (const face of f.faces) {
				if (reserved(f)) expect(face.original, `${face.file} is cut, and its licence reserves the name`).toBeUndefined();
				else expect(face.original, face.file).toMatch(/^[0-9a-f]{64}$/);
			}
		}
		// Iosevka whole is 8.5 MB a face.
		for (const f of FONTS.filter((x) => x.role === 'mono')) for (const face of f.faces) expect(statSync(join(dir, face.file)).size, face.file).toBeLessThan(600_000);
	});

	it('pins every file it names, and the folder holds nothing else', () => {
		const named = FONTS.flatMap((f) => [f.licence, ...f.faces]);
		for (const x of named) expect(sha(x.file), x.file).toBe(x.sha256);
		expect(readdirSync(dir).sort()).toEqual([...new Set(named.map((x) => x.file))].sort());
	});

	it('has the terminal symbols as a family of their own, not a choice in any setting', () => {
		const symbols = FONTS.filter((f) => f.role === 'symbols');
		expect(symbols.map((f) => f.family)).toEqual(['Symbols Nerd Font Mono']);
		expect(Object.values(FONT_CHOICES).flat().some((c) => c.id === 'nerd-symbols')).toBe(false);
		expect(emitFontsCss()).not.toContain('nerd-symbols');
	});

	it('gives every family ttf faces and a licence, and a reading font its size factor', () => {
		for (const f of FONTS) {
			expect(f.faces.length, f.id).toBeGreaterThan(0);
			for (const face of f.faces) expect(face.file).toMatch(/^[A-Za-z0-9-]+\.ttf$/);
			if (f.role === 'read') expect(f.sizeFactor, f.id).toBeGreaterThan(1);
			else expect(f.sizeFactor, f.id).toBeUndefined();
		}
	});
});

describe('the fonts sheet', () => {
	const css = emitFontsCss();
	it('has a face per file and the defaults on the bare :root', () => {
		expect(css.match(/@font-face/g)).toHaveLength(FONTS.flatMap((f) => f.faces).length);
		expect(css).toContain("src: url('typefaces/Geist-Variable.ttf') format('truetype');\n\tfont-weight: 100 900;\n\tfont-style: normal;");
		expect(css).toContain(":root {\n\t--gj-font-ui: 'Geist', system-ui, sans-serif;\n\t--gj-font-mono: 'Adwaita Mono', 'Symbols Nerd Font Mono', ui-monospace, monospace;\n\t--gj-font-read: var(--gj-font-ui);\n\t--gj-read-scale: 1;\n}");
	});
	it('sets the others by attribute, a reading font with its size factor', () => {
		expect(css).toContain(":root[data-font-ui='space'] {\n\t--gj-font-ui: 'Space Grotesk', system-ui, sans-serif;\n}");
		expect(css).toContain(":root[data-font-read='newsreader'] {\n\t--gj-font-read: 'Newsreader', Georgia, serif;\n\t--gj-read-scale: 1.2;\n}");
		expect(css).toContain(":root[data-font-mono='iosevka'] {\n\t--gj-font-mono: 'Iosevka', 'Symbols Nerd Font Mono', ui-monospace, monospace;\n}");
		expect(css).not.toContain("data-font-ui='geist'");
		expect(css).not.toContain("data-font-mono='adwaita'");
	});
});
