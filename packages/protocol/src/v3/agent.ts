// Answers to the requests that reach an agent's session by its terminal's address, for a client that follows
// no session: `agent.send`, `agent.receipt` (the requests are in ../messages.ts).
import { z } from 'zod';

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
