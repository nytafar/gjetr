// What a source becomes: the golden for fixtures/conversation/<agent>/<case>/turns.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { claudePending, claudeReducer, type ClaudeState } from '../src/claude.ts';
import { codexPending, codexReducer, eventsFromRecording, type CodexState, type ThreadEvent } from '../src/codex.ts';
import { project } from '../src/project.ts';

export function claudeLines(dir: string): string[] {
	return readFileSync(join(dir, 'transcript.jsonl'), 'utf8').split('\n').filter((l) => l.trim());
}

/** messages.jsonl → thread events: an App Server recording `{ dir, msg, epoch? }`, or events as they are. */
export function codexEvents(dir: string): ThreadEvent[] {
	return eventsFromRecording(readFileSync(join(dir, 'messages.jsonl'), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)));
}

export function claudeState(lines: readonly string[]): ClaudeState {
	const s = claudeReducer.empty();
	claudeReducer.reduce(s, lines);
	return s;
}

export function codexState(events: readonly ThreadEvent[]): CodexState {
	const s = codexReducer.empty();
	codexReducer.reduce(s, events);
	return s;
}

export function golden(agent: 'claude' | 'codex', dir: string): unknown {
	if (agent === 'claude') {
		const s = claudeState(claudeLines(dir));
		return { turns: project(s, 'all'), earlier: s.earlierIds.length, removed: [...s.removed], facts: s.facts, raw: s.raw, pending: claudePending(s), inAgent: s.claude.inAgent };
	}
	const s = codexState(codexEvents(dir));
	return { turns: project(s, 'all'), earlier: s.earlierIds.length, facts: s.facts, raw: s.raw, pending: codexPending(s), landed: [...s.codex.landed] };
}
