// Which lines the fused provider takes (design 09, ADR-0003): a managed Codex on this machine with a
// thread. Plain Codex, Claude Code, a managed Codex on another machine (ssh comes later) and a draft
// with no thread yet stay mediated.
import type { LineInfo } from '@gjetr-live/protocol';
import type { HerdrTerminal } from '@gjetr-live/herdr';
import { L, type ManagedBinding } from './managed.ts';

const PREFIX = 'hc:';

export function fusedBindingFor(line: Pick<LineInfo, 'id' | 'kind'>, terminal: (addr: string) => HerdrTerminal | undefined, bindings: Map<string, ManagedBinding>): ManagedBinding | null {
	if (line.kind !== 'session' || !line.id.startsWith(PREFIX)) return null;
	const id = terminal(line.id.slice(PREFIX.length))?.labels[L.id];
	const b = id ? bindings.get(id) : undefined;
	return b?.local && b.thread ? b : null;
}
