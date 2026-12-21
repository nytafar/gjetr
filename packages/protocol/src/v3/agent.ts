// Answers to the requests that reach an agent's session by its terminal's address, for a client that follows
// no session: `agent.read`, `agent.screen`, `agent.send`, `agent.receipt` (the requests are in ../messages.ts).
import { z } from 'zod';
import { AgentReceipt } from './receipt.ts';
import { SessionSnap3 } from './session.ts';

const Id = z.string().min(1).max(200);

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
