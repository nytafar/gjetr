// The agent states' glyphs (ADR-0020): what tells a state apart without colour, in every theme. Colour is on
// top. One table, written into the sheets (emitScalesCss: --gj-glyph-<state>) and into Compose (gen-kotlin:
// GjGlyphs); a new state needs a glyph of its own, which the test of this table asks for.

export const AGENT_STATES = ['blocked', 'working', 'done', 'error', 'idle'] as const;
export type AgentState = (typeof AGENT_STATES)[number];

export const STATE_GLYPHS: Record<AgentState, string> = {
	blocked: '●', // needs you
	working: '◐',
	done: '✓',
	error: '!', // stopped
	idle: '○',
};
