/**
 * What happens to a webhook once it is verified and normalised, whichever
 * provider it came from: persist, acknowledge, then let the agent answer.
 */

import { after } from "next/server";

import { handleInboundMessage } from "@/lib/agent/inbound";
import { maybeLearnPlaybook } from "@/lib/agent/learner";
import { maybeTitleConversation } from "@/lib/agent/titler";
import { applyDeliveryStatus, recordInbound } from "@/lib/conversations/store";
import type { Conversation, Message } from "@/lib/conversations/types";
import { transcribeIfVoice } from "@/lib/speech/transcribe";
import { saveIfImage } from "@/lib/storage/chat-images";

import type { NormalizedPayload } from "./normalize";

/** Returns the 200 the provider is waiting for. */
export async function receive({
  inbound,
  statuses,
}: Pick<NormalizedPayload, "inbound" | "statuses">): Promise<Response> {
  // Duplicates are expected, not exceptional.
  const fresh: Array<{ message: Message; conversation: Conversation }> = [];
  for (const input of inbound) {
    const result = await recordInbound(input);
    if (result.status === "recorded") {
      fresh.push({ message: result.message, conversation: result.conversation });
    } else {
      console.log(`[whatsapp:webhook] duplicate ${result.providerMessageId}, skipped`);
    }
  }

  for (const status of statuses) {
    await applyDeliveryStatus(status.providerMessageId, status.status, status.error);
  }

  // Agent turns run after the response. Scheduled before returning, executed
  // after — an LLM call must never sit between the provider and its 200.
  if (fresh.length > 0) {
    // On its own, so a slow upload does not hold up the reply.
    after(() => Promise.all(fresh.map(({ message }) => saveIfImage(message))));

    after(async () => {
      // Before the agent, and also when it is off: operators read them too. All
      // at once, because a turn waits for the other voice messages in its
      // conversation and would wait for one this loop has not reached.
      const readable = await Promise.all(
        fresh.map(async ({ message, conversation }) => ({
          message: await transcribeIfVoice(message),
          conversation,
        })),
      );
      const touched = new Set<string>();
      const closed = new Set<string>();
      for (const { message, conversation } of readable) {
        touched.add(conversation.id);
        try {
          const outcome = await handleInboundMessage(message, conversation);
          if (outcome.closedCase) closed.add(conversation.id);
        } catch (cause) {
          // One failed turn must not stop the others.
          console.error(`[whatsapp:webhook] agent turn failed for ${message.id}:`, cause);
        }
      }
      // Title untitled threads once the reply is out, so it never delays the guest.
      for (const id of touched) await maybeTitleConversation(id);
      // Last, so reviewing a finished case never delays another guest's answer
      // and the transcript it reads already has the goodbye in it.
      for (const id of closed) await maybeLearnPlaybook(id);
    });
  }

  return Response.json({
    received: inbound.length,
    recorded: fresh.length,
    statuses: statuses.length,
  });
}
