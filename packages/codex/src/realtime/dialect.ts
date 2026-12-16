// The pure part of the Codex realtime adapter: params out, notifications in. Tested by replaying
// recordings (pattern: kimaki realtime/src/replay.test.ts, MIT).
//
// Transcript source: `thread/realtime/transcript/{delta,done}` (role + text). Codex 0.174 sometimes
// also sends `thread/realtime/item/*`, and sometimes only the former (research/a1-probe.md), so the
// adapter reads only `transcript/*` and ignores `item/*`. Otherwise every line would be doubled.
import type { VoiceEvent, VoiceOpenRequest } from '@gjetr-live/engine';

/**
 * Params for thread/realtime/start in the mediated topology.
 *
 * The voice instructions go first in `initialItems`, as a developer entry: Codex 0.178 ignores
 * `prompt` (and `experimental_realtime_ws_backend_prompt`), and a voice started with only `prompt`
 * answers as ChatGPT in whatever language it last heard (research/codex-session-voice-probe.md §6, §8).
 * `prompt` still carries the same text, so a Codex that honours it again gets the same instructions.
 */
export function encodeStart(threadId: string, req: VoiceOpenRequest): Record<string, unknown> {
	const items = [...(req.instructions ? [{ role: 'developer', text: req.instructions }] : []), ...req.seed.map((s) => ({ role: s.role, text: s.text }))];
	return {
		threadId,
		version: 'v3',
		outputModality: 'audio',
		transport: { type: 'webrtc', sdp: req.media.sdp },
		prompt: req.instructions,
		includeStartupContext: false,
		...(items.length > 0 ? { initialItems: items } : {}),
		clientManagedHandoffs: true,
		delegationAckFiller: false,
		realtimeStartInstructions: 'Do no work. Reply only: [FINAL]',
		voiceSessionId: req.callId,
	};
}

export type RealtimeDecoder = (method: string, params: any, lastError: string | null) => VoiceEvent[];

/** A stateful decoder for one voice thread (it accumulates transcript deltas). */
export function decodeRealtime(threadId: string): RealtimeDecoder {
	const partial: Record<'user' | 'assistant', string> = { user: '', assistant: '' };
	let n = 0;
	const item: Record<'user' | 'assistant', string> = { user: 'u0', assistant: 'a0' };
	return (method, params, lastError) => {
		if (!params || params.threadId !== threadId) return [];
		switch (method) {
			case 'thread/realtime/transcript/delta': {
				const role = params.role === 'assistant' ? 'assistant' : params.role === 'user' ? 'user' : null;
				if (!role || typeof params.delta !== 'string') return [];
				if (!partial[role]) item[role] = `${role[0]}${++n}`;
				partial[role] += params.delta;
				return [{ type: 'transcript', role, text: partial[role].trim(), final: false, itemId: item[role] }];
			}
			case 'thread/realtime/transcript/done': {
				const role = params.role === 'assistant' ? 'assistant' : params.role === 'user' ? 'user' : null;
				if (!role || typeof params.text !== 'string') return [];
				const id = partial[role] ? item[role] : `${role[0]}${++n}`;
				partial[role] = '';
				const text = params.text.trim();
				return text ? [{ type: 'transcript', role, text, final: true, itemId: id }] : [];
			}
			case 'thread/realtime/itemAdded': {
				const it = params.item;
				if (it?.type !== 'handoff_request') return [];
				const id = String(it.handoff_id ?? it.item_id ?? '');
				const text = String(it.input_transcript ?? '').trim();
				return id && text ? [{ type: 'handoff', id, text }] : [];
			}
			case 'thread/realtime/closed': {
				const reason = String(params.reason ?? '');
				if (reason === 'requested') return [{ type: 'closed', reason: 'requested' }];
				return [{ type: 'closed', reason: lastError ? 'error' : 'provider', message: lastError ?? reason }];
			}
			default:
				return [];
		}
	};
}

export const createDecoder = decodeRealtime;
