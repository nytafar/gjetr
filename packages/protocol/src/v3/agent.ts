// Answers to the requests that reach an agent's session by its terminal's address, for a client that follows
// no session: `agent.read`, `agent.screen`, `agent.send`, `agent.receipt` (the requests are in ../messages.ts).
import { z } from 'zod';
import { SessionSnap3 } from './session.ts';

const Id = z.string().min(1).max(200);

/**
 * What became of a prompt.
 * - landed: it is in the conversation.
 * - handed-over: the agent or its terminal took it; the conversation does not show it (yet).
 * - queued: the host holds it until the agent is at rest.
 * - not-sent: the agent does not have it. `code` and `reason` say why.
 * - unknown: the agent may have it. `reason` says what is known. Ask for the receipt again later.
 */
export const AgentReceipt = z.object({
	promptId: Id,
	addr: Id,
	state: z.enum(['landed', 'handed-over', 'queued', 'not-sent', 'unknown']),
	/** When it was taken on, or handed over. */
	at: z.string().max(40),
	/** hc's word on whether the agent began working on it; absent where hc was not asked or does not know. */
	started: z.boolean().optional(),
	/** With not-sent: an error code of the session feature, or `removed` for one taken out of the queue. */
	code: z.string().min(1).max(60).optional(),
	reason: z.string().max(400).optional(),
	/** Nothing was typed for this promptId: it is the same words as this earlier prompt, whose receipt this is. */
	repeatOf: Id.optional(),
});
export type AgentReceipt = z.infer<typeof AgentReceipt>;

/** A session read by address: what a subscription's snapshot holds, and the prompts it does not show yet. */
export const AgentPage = SessionSnap3.omit({ replaces: true, rows: true }).extend({
	/** Prompts on their way to it, oldest first: held, handed over but not seen in the conversation, or in doubt. */
	messages: z.array(AgentReceipt.extend({
		/** Its first characters. */
		text: z.string().max(400),
	})),
});
export type AgentPage = z.infer<typeof AgentPage>;

export const AgentScreen = z.object({
	addr: Id,
	text: z.string(),
	at: z.string().max(40),
	/** Part of what was asked for may be missing: older lines were cut, or hc could not read them. */
	partial: z.literal(true).optional(),
});
export type AgentScreen = z.infer<typeof AgentScreen>;
