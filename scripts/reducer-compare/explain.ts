// The structure of the lines behind turns only one reducer has: line types and flags, never content.
//   node scripts/reducer-compare/run.mjs explain <transcript.jsonl>...
import { readFileSync } from 'node:fs';
import { claudeParser } from '@plugin/agents/claude/transcript';
import { claudeState } from '@repo/packages/conversation/test/golden.ts';
import { project } from '@repo/packages/conversation/src/project.ts';
import { projectPluginTurns } from './project-plugin.ts';
for (const path of process.argv.slice(2)) {
	const lines = readFileSync(path, 'utf8').split('\n').filter((l) => l.trim());
	const a = project(claudeState(lines), 'all');
	const s = claudeParser.empty();
	claudeParser.reduce(s, lines);
	const b = projectPluginTurns(s.turns, 'claude-code');
	const ids = (t: { id: string }[]) => new Set(t.map((x) => x.id));
	const ai = ids(a), bi = ids(b);
	const shape = (id: string) => {
		const idx = lines.findIndex((l) => l.includes(`"uuid":"${id}"`) || l.includes(`"id":"${id}"`));
		if (idx < 0) return `(no line for ${id.slice(0, 12)})`;
		const j = JSON.parse(lines[idx]!);
		const c = j.message?.content;
		const ctype = typeof c === 'string' ? `string:${(/^\s*<([a-z-]+)>/.exec(c)?.[1]) ?? 'plain'}` : Array.isArray(c) ? `blocks:${c.map((x: any) => x.type).join('+')}` : typeof c;
		return `line ${idx + 1}/${lines.length} type=${j.type} sub=${j.subtype ?? '-'} meta=${j.isMeta ?? '-'} side=${j.isSidechain ?? '-'} origin=${j.origin?.kind ?? '-'} src=${j.promptSource ?? '-'} pm=${'permissionMode' in j} entry=${j.entrypoint ?? '-'} parentNull=${j.parentUuid === null} content=${ctype}`;
	};
	for (const t of a) if (!bi.has(t.id)) console.log('only gjetr-live', t.prompt ? 'prompt' : 'noprompt', shape(t.id.replace(/^nop:/, '')));
	for (const t of b) if (!ai.has(t.id)) console.log('only plugin   ', t.prompt ? 'prompt' : 'noprompt', shape(t.id));
}
