import { describe, expect, it } from 'vitest';
import { OMARCHY_TWINS, THEMES, currentOmarchy, deriveAll } from '../src/index.ts';

const palette = (ground: string, mode = 'dark') =>
	`mode = "${mode}"\nbackground = "${ground}"\nforeground = "${mode === 'dark' ? '#eeeeee' : '#111111'}"\naccent = "#7aa2f7"\nred = "#f7768e"\nyellow = "#e0af68"\ngreen = "#9ece6a"\nblue = "#7aa2f7"\n`;

describe('the theme Omarchy shows', () => {
	it('is our own version where we have one, in the mode Omarchy has', () => {
		for (const [slug, t] of Object.entries(OMARCHY_TWINS)) {
			const ours = THEMES.find((x) => x.id === t.theme);
			expect(ours?.[t.mode], `${slug}: ${t.theme} has a ${t.mode} mode`).toBeDefined();
			const now = currentOmarchy(`${slug}\n`, palette(t.ground.toUpperCase(), t.mode));
			expect(now.id).toBe('omarchy');
			expect(now[t.mode]).toBe(ours?.[t.mode]);
			expect(now[t.mode === 'dark' ? 'light' : 'dark']).toBeUndefined();
		}
	});

	it('is their palette, derived, where we have none or the person has changed it', () => {
		const night = currentOmarchy('tokyo-night', palette('#1a1b26'));
		expect(night.name).toBe('Tokyo Night');
		expect(night.dark?.seeds.accent).toBe('#7aa2f7');
		expect(deriveAll(night).map((d) => `${d.theme}/${d.mode}/${d.oled}`)).toEqual(['omarchy/dark/false', 'omarchy/dark/true']);
		expect(currentOmarchy('kanagawa', palette('#000000')).dark?.seeds.ground).toBe('#000000');
	});

	it('takes the name as it is on the screen too, and nothing from the prototype', () => {
		expect(currentOmarchy('Flexoki Light', palette('#FFFCF0', 'light')).light).toBe(THEMES.find((t) => t.id === 'flexoki')?.light);
		expect(currentOmarchy('constructor', palette('#101010')).dark?.seeds.ground).toBe('#101010');
		expect(currentOmarchy('', palette('#101010')).name).toBe('Omarchy');
		expect(() => currentOmarchy('x', 'mode = "dark"')).toThrow();
	});
});
