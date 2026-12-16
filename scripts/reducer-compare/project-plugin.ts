// The plugin's turns as protocol v1 turns, for the comparison scripts: the host's own projection
// (apps/host/src/session/fromPlugin.ts: plugin Turn → DraftTurn) and then projectTurn().
import type { Turn as PluginTurn } from '@gjetr-live/plugin/turns';
import type { Turn } from '@repo/packages/conversation/src/model.ts';
import { projectTurn, type ProjectOptions } from '@repo/packages/conversation/src/project.ts';
import { draftTurn, type Agent } from '@repo/apps/host/src/session/fromPlugin.ts';

export { draftTurn, type Agent };

/** The plugin's turns as v1 turns, numbered after `earlier` turns not held. */
export function projectPluginTurns(turns: readonly PluginTurn[], agent: Agent, opts: ProjectOptions & { earlier?: number } = {}): Turn[] {
	const last = turns.length - 1;
	return turns.map((t, i) => projectTurn(draftTurn(t, agent, i === last), (opts.earlier ?? 0) + i + 1, { ...opts, newest: i === last }));
}
