// Prints a theme for themes.ts from one or two Ghostty theme files (a dark one, a light one, or both):
//   node packages/theme/scripts/from-ghostty.ts <id> "<Name>" "<credit>" <file> [<file>]
// The result is a starting point: paste it into src/themes.ts, look at it in the gallery and tune it there.
import { readFileSync } from 'node:fs';
import { derive } from '../src/derive.ts';
import { fromGhostty } from '../src/ghostty.ts';

const [id, name, credit, ...files] = process.argv.slice(2);
if (!id || !name || credit === undefined || !files.length) {
	console.error('usage: from-ghostty.ts <id> "<Name>" "<credit: author, source, licence>" <file> [<file>]');
	process.exit(1);
}
const theme = fromGhostty(id, name, files.map((f) => readFileSync(f, 'utf8')), credit || undefined);
const line = (o: unknown): string => JSON.stringify(o).replace(/"([a-zA-Z]+)":/g, '$1: ').replace(/":"/g, '": "').replace(/"/g, "'").replace(/,/g, ', ').replace(/\{/g, '{ ').replace(/\}/g, ' }');
const mode = (m: 'dark' | 'light'): string => {
	const s = theme[m];
	return s ? `\t${m}: {\n\t\tseeds: ${line(s.seeds)},\n\t\troles: ${line(s.roles)},\n\t\tansi: ${line(s.ansi)},\n\t},\n` : '';
};
console.log(`const ${id.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}: ThemeSource = {\n\tid: '${id}',\n\tname: '${name}',\n${theme.credit ? `\tcredit: '${theme.credit.replace(/'/g, "\\'")}',\n` : ''}${mode('dark')}${mode('light')}};`);
// What the derivation had to move to reach its floors: the first things to tune.
for (const m of ['dark', 'light'] as const) {
	if (!theme[m]) continue;
	for (const x of derive(theme, m).moved) console.error(`${m}: ${x.role} ${x.from} → ${x.to} (floor ${x.floor})`);
}
