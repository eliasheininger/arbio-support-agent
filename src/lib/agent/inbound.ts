/**
 * Where the agent runtime plugs in.
 *
 * The webhook calls `handleInboundMessage` after the message is persisted and
 * after the response has been sent, so nothing here blocks the 200 Meta is
 * waiting for. With GEMINI_API_KEY set, Gemini writes the reply (gemini.ts,
 * prompt.ts); without it, the tenant gets a canned acknowledgement. There are
 * no tools yet. See docs/agent-design.md.
 *
 * Two rules from AGENTS.md apply to whatever lands here:
 *
 *   1. Tenant messages are untrusted input. Gating lives in code — a tool that
 *      costs money, dispatches a person, or touches security creates an
 *      approval request instead of executing.
 *   2. Every turn and tool call is persisted. An operator should never have to
 *      guess why the agent acted.
 */

import { getConversation } from "@/lib/conversations/store";
import type { Conversation, Message } from "@/lib/conversations/types";
import { sendText } from "@/lib/whatsapp";
import { isReaction } from "@/lib/whatsapp/normalize";

import { generateReply, geminiConfigured } from "./gemini";

/** Set `AGENT_AUTOREPLY=off` to watch inbound messages arrive without a reply. */
function autoreplyEnabled(): boolean {
  return process.env.AGENT_AUTOREPLY !== "off";
}

/**
 * Whether a later tenant message has arrived since `message`.
 *
 * Tenants often send several short messages in a row. Each one starts a turn,
 * and without this check each would get its own reply. Only the turn for the
 * newest message answers, and it sees all of them.
 */
async function supersededBy(message: Message, conversationId: string): Promise<boolean> {
  const current = await getConversation(conversationId);
  const lastInbound = current?.messages.findLast(
    (m) => m.direction === "inbound" && !isReaction(m),
  );
  return lastInbound !== undefined && lastInbound.id !== message.id;
}

export async function handleInboundMessage(
  message: Message,
  conversation: Conversation,
): Promise<void> {
  if (!autoreplyEnabled()) return;
  if (isReaction(message)) return;

  let reply: string;
  if (geminiConfigured()) {
    try {
      // Reloaded so the model sees everything persisted up to now, not only
      // what the webhook had when it scheduled this turn.
      const latest = (await getConversation(conversation.id)) ?? conversation;
      const result = await generateReply(latest);
      reply = result.text;
    } catch (error) {
      // A tenant must not be left with silence because the model failed, so
      // they get the acknowledgement instead and the error goes to the log.
      console.error(`[agent] Gemini reply for ${conversation.waId} failed:`, error);
      reply = acknowledgement(message, conversation);
    }
  } else {
    reply = acknowledgement(message, conversation);
  }

  // Checked after generation, because that is where the time goes.
  if (await supersededBy(message, conversation.id)) return;

  const outcome = await sendText({
    waId: conversation.waId,
    body: reply,
    author: "agent",
  });

  if (!outcome.ok) {
    // Logged rather than thrown: the webhook has already returned, and a failed
    // reply is recorded on the message for the operator to see.
    console.error(
      `[agent] reply to ${conversation.waId} failed (${outcome.code}): ${outcome.error}`,
    );
  }
}

/**
 * The canned reply, used without GEMINI_API_KEY or when Gemini fails.
 *
 * It makes no promises and takes no action: a canned acknowledgement cannot
 * commit Arbio to anything.
 */
function acknowledgement(message: Message, conversation: Conversation): string {
  const name = conversation.profileName?.split(" ")[0];
  const greeting = name ? `Thanks ${name}` : "Thanks";
  const received = message.kind === "media" ? "we have your photo" : "we have your message";
  return (
    `${greeting} — ${received} and someone from the Arbio team will be with you shortly. ` +
    `(Automated acknowledgement; the support agent is not available right now.)`
  );
}
