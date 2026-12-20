// Live profiles: set-ups of the Codex session provider that can be tried against each other. Each
// is its own provider (`codex-<name>`), picked per line kind in the host's config (`live.cos`,
// `live.sessions`). A profile only states what differs from the fused provider's defaults.
//
// `stock` is as near Codex's own client (the TUI, rust-v0.178.0) as this topology allows: the voice
// session lives as long as the call (no parking), a final answer is sent to be spoken when it comes,
// as written and in one piece, one over the TUI's cap is left as text, and it counts as said only
// when the voice starts to talk after it (`tui/src/chatwidget/realtime.rs`: MAX_SPEAKABLE_FINAL_TOKENS,
// speak_completed_realtime_delegation, the caption rule). It differs from the TUI in two ways: Codex
// creates the WebRTC call (`transport: webrtc`, not `existingCall`), and the voice instructions are
// still sent, as the first initial item; `stock-bare` drops those too. `stock-music` is stock with
// the device's hold music while the agent works (no parking: the line stays open).
import type { Readout } from '@gjetr/engine';

export interface LiveProfile {
	readout?: Readout;
	maxSayChars?: number;
	includeStartupContext?: boolean;
	voiceInstructions?: boolean;
}

/** The TUI speaks a final of at most 990 tokens, counted as bytes / 4. */
const STOCK_MAX_SAY_CHARS = 3900;

// The reference: the line is silent while the agent works, whatever the device's music setting says.
const STOCK_READOUT: Readout = { park: false, pace: 'at-once', settleMs: 0, shape: 'whole', dedupe: false, backlog: false, confirm: 'caption', workMusic: false };

export const LIVE_PROFILES = {
	/** The fused provider as it was: the engine's queue, parking, and said on the acknowledgement. */
	fused: {},
	stock: { readout: STOCK_READOUT, maxSayChars: STOCK_MAX_SAY_CHARS },
	/** Stock, and the device's hold music while the agent works: the line stays open and nothing else differs. */
	'stock-music': { readout: { ...STOCK_READOUT, workMusic: true }, maxSayChars: STOCK_MAX_SAY_CHARS },
	/**
	 * stock-music, and Codex's own startup context for the voice (`includeStartupContext`): what Codex
	 * builds of the thread, recent work and the workspace, added to the voice's prompt. Codex writes the
	 * text it built to its own log (logs_2.sqlite, target codex_core::realtime_context); the host logs none of it.
	 */
	'stock-music-context': { readout: { ...STOCK_READOUT, workMusic: true }, maxSayChars: STOCK_MAX_SAY_CHARS, includeStartupContext: true },
	'stock-bare': { readout: STOCK_READOUT, maxSayChars: STOCK_MAX_SAY_CHARS, voiceInstructions: false },
} satisfies Record<string, LiveProfile>;

export type LiveProfileName = keyof typeof LIVE_PROFILES;

export function isLiveProfile(name: string): name is LiveProfileName {
	return Object.hasOwn(LIVE_PROFILES, name);
}
