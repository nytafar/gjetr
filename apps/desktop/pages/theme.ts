// The Linux app's half of the theme package: run in JavaScriptCore (linux/src/theme.rs), so that Omarchy's
// palette goes through the same derivation there as on the host, with no second one in Rust to keep in step.
import { currentOmarchy, deriveAll, emitThemesCss } from '../../../packages/theme/src/index.ts';

/** What the core reads (core/src/theme.rs `HostTheme`): the tables, and the same as a sheet for the pages. */
(globalThis as Record<string, unknown>).gjetrOmarchy = (themeName: string, colorsToml: string): string => {
	const theme = currentOmarchy(themeName, colorsToml);
	const modes = deriveAll(theme).map(({ moved: _moved, elev: _elev, ...d }) => d);
	return JSON.stringify({ name: theme.name, modes, css: emitThemesCss(deriveAll(theme), '') });
};
