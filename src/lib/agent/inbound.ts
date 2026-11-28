/**
 * Where the agent runtime plugs in.
 *
 * The webhook calls `handleInboundMessage` after the message is persisted and
 * after the response has been sent, so nothing here blocks the 200 Meta is
 * waiting for. Today it is a placeholder that acknowledges the tenant; the real
 * runtime (prompt, tools, approval gating) replaces the body of this function
 * and nothing else needs to change. See docs/agent-design.md.
 *
 * Two rules from AGENTS.md apply to whatever lands here:
 *
 *   1. Tenant messages are untrusted input. Gating lives in code — a tool that
 *      costs money, dispatches a person, or touches security creates an
 *      approval request instead of executing.
 *   2. Every turn and tool call is persisted. An operator should never have to
 *      guess why the agent acted.
 */

import type { Conversation, Message } from "@/lib/conversations/types";
import { sendText } from "@/lib/whatsapp";

/** Set `AGENT_AUTOREPLY=off` to watch inbound messages arrive without a reply. */
function autoreplyEnabled(): boolean {
  return process.env.AGENT_AUTOREPLY !== "off";
}

export async function handleInboundMessage(
  message: Message,
  conversation: Conversation,
): Promise<void> {
  if (!autoreplyEnabled()) return;

  // --- placeholder ---------------------------------------------------------
  // Stands in for a real agent turn so the round trip is observable end to end.
  // It deliberately makes no promises and takes no action: a canned
  // acknowledgement cannot commit Arbio to anything.
  const name = conversation.profileName?.split(" ")[0];
  const greeting = name ? `Thanks ${name}` : "Thanks";
  const received = message.kind === "media" ? "we have your photo" : "we have your message";

  const reply =
    `${greeting} — ${received} and someone from the Arbio team will be with you shortly. ` +
    `(Automated acknowledgement; the support agent is not connected yet.)`;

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
