// Real composition (codex app-server + GPT-Live + CoS). Filled in by H5–H9.
import type { Targets, VoiceProvider } from '@gjetr-live/engine';
import type { HostConfig } from './config.ts';

export async function realComposition(_cfg: HostConfig): Promise<{ voice: VoiceProvider; targets: Targets; close(): Promise<void> }> {
	throw new Error('real composition not built yet: run `gjetr-live serve --fake`');
}
