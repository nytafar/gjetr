// The fake host (`gjetr-live serve --fake`): the real engine with a fake voice and echo targets.
// After each call opens it plays a short script: user utterance → delegation → answer → spoken.
// The Kotlin track and the cross-language tests run against this.
import type { Clock } from '@gjetr-live/protocol';
import type { Targets, VoiceProvider } from '@gjetr-live/engine';
import { echoTargets, fakeVoiceProvider } from '@gjetr-live/engine/testing';

export const DEMO_UTTERANCE = 'Hvor mange terminaler kjører?';
export const DEMO_ANSWER_PREFIX = 'Falsk CoS svarer';

export function fakeComposition(clock: Clock, opts: { scriptDelayMs?: number; answerDelayMs?: number } = {}): { voice: VoiceProvider; targets: Targets } {
	const inner = fakeVoiceProvider({ echoSpeech: true });
	const voice: VoiceProvider = {
		id: 'fake-demo',
		capabilities: () => inner.capabilities(),
		async open(req, signal) {
			const s = await inner.open(req, signal);
			clock.after(opts.scriptDelayMs ?? 800, () => {
				s.user(DEMO_UTTERANCE);
				s.handoff(`demo-${req.callId}`, DEMO_UTTERANCE);
			});
			return s;
		},
	};
	const targets = echoTargets({ clock, delayMs: opts.answerDelayMs ?? 500, prefix: DEMO_ANSWER_PREFIX });
	return { voice, targets };
}
