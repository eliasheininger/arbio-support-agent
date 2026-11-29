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
import { waitForTranscriptions } from "@/lib/speech/transcribe";
import { waitForPhotos } from "@/lib/storage/chat-images";
import { sendText } from "@/lib/whatsapp";
import { isReaction } from "@/lib/whatsapp/normalize";

import { record, summarise } from "./activity";
import { geminiConfigured } from "./gemini";
import { ensurePlaybooksLoaded } from "./playbooks";
import { runAgentTurn } from "./run";
import {
  createApproval,
  ensureStateLoaded,
  flagForAttention,
  getAgentState,
  getMode,
  markProgress,
} from "./state";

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
async function supersededBy(
  message: Message,
  conversationId: string,
): Promise<boolean> {
  const current = await getConversation(conversationId);
  // If an operator deleted the chat while this turn was in flight, do not
  // send a reply that would resurrect it.
  if (!current) return true;
  const lastInbound = current.messages.findLast(
    (m) => m.direction === "inbound" && !isReaction(m),
  );
  return lastInbound !== undefined && lastInbound.id !== message.id;
}

/** What the caller has to follow up on once the guest has been answered. */
export interface InboundOutcome {
  /** The agent closed the case during this turn. */
  closedCase: boolean;
}

export async function handleInboundMessage(
  message: Message,
  conversation: Conversation,
): Promise<InboundOutcome> {
  if (!autoreplyEnabled() || isReaction(message)) return { closedCase: false };

  await ensureStateLoaded();
  const closedBefore = getAgentState(conversation.id).closedAt;
  await answerInbound(message, conversation);
  const closedAfter = getAgentState(conversation.id).closedAt;
  return { closedCase: Boolean(closedAfter) && closedAfter !== closedBefore };
}

async function answerInbound(
  message: Message,
  conversation: Conversation,
): Promise<void> {
  // Before anything reads or writes the mode: a cold process has an empty
  // map, and would take a conversation an operator put on manual for one on
  // auto and answer over them. It has to come before the transcription
  // check below as well — that path calls flagForAttention, and hydration
  // skips a conversation already in the map, so a write that landed first
  // would stop the stored state from ever being read back.
  await Promise.all([ensureStateLoaded(), ensurePlaybooksLoaded()]);

  // The turn for the newest message answers for all of them, so it must not
  // start while one is still unreadable.
  await waitForTranscriptions(conversation.id);
  // The same for a photo: the turn looks at it, and it is saved beside the
  // turn rather than before it.
  await waitForPhotos(conversation.id);

  if (message.media?.transcription?.state === "failed") {
    // Nobody knows what the guest said, and it may be urgent.
    flagForAttention(conversation.id, "A voice message could not be transcribed");
  }

  let reply: string;
  // Who had the conversation before this turn ran. The exemption below is
  // for the single turn that performs the handover, and this is what makes
  // it single: a conversation already on manual gets no reply even if the
  // model calls escalate_to_human again, which it does — the first version
  // of this check keyed off the escalation alone, and the agent went on
  // answering an emergency it had already handed to a person.
  const modeBefore = getMode(conversation.id);
  let handedOver = false;
  if (geminiConfigured()) {
    try {
      // Reloaded so the model sees everything persisted up to now, not only
      // what the webhook had when it scheduled this turn.
      const latest = (await getConversation(conversation.id)) ?? conversation;
      const turn = await runAgentTurn(latest);

      // Every tool call is logged. AGENTS.md asks for them in the transcript;
      // the store has nowhere to put them yet, so this is the record until it
      // does, and it is the only way to see why the agent answered as it did.
      for (const call of turn.toolCalls) {
        console.info(
          `[agent] ${conversation.waId} ${call.gate === "approval" ? "proposed" : "called"} ${call.name}`,
          call.args,
        );
      }

      if (turn.kind === "approval") {
        // The agent wants to do something only a human may allow. The proposal
        // is stored, which is what puts the card in front of an operator and
        // marks the conversation as needing attention.
        createApproval({
          conversationId: conversation.id,
          ...turn.proposal,
        });
        reply =
          turn.text ??
          "Thanks — I am checking this with the team and will come back to you.";
      } else {
        reply = turn.text;
        if (turn.escalated) {
          handedOver = true;
          // escalate_to_human has already recorded why and taken the
          // conversation off the agent. This is the backstop for a turn that
          // reported an escalation without the tool having run.
          if (!getAgentState(conversation.id).handover) {
            flagForAttention(conversation.id, "Agent handed over to a human");
          }
        }
      }
    } catch (error) {
      // A tenant must not be left with silence because the model failed, so
      // they get the acknowledgement instead. The reason goes to the activity
      // log as well as the server console: a turn that ran no tools and sent a
      // canned reply is otherwise indistinguishable from one that was never
      // attempted, which is exactly how a broken tool schema stayed hidden
      // once already.
      console.error(
        `[agent] Gemini reply for ${conversation.waId} failed:`,
        error,
      );
      record({
        type: "turn",
        turnId: `failed-${Date.now()}`,
        conversationId: conversation.id,
        waId: conversation.waId,
        name: "turn failed",
        summary: String(error).slice(0, 400),
      });
      reply = acknowledgement(message, conversation);
    }
  } else {
    reply = acknowledgement(message, conversation);
  }

  // Checked after generation, because that is where the time goes.
  if (await supersededBy(message, conversation.id)) return;

  // Manual mode stops here, one step short of speaking.
  //
  // The turn above still ran: the agent read the message, looked things up,
  // and may have proposed a gated action — a proposal is a question for a
  // human whoever is holding the conversation. What it does not get to do is
  // answer. Two voices replying to one guest is worse than a slow reply, and
  // the operator took the conversation precisely to stop the first one.
  //
  // Read here rather than at the top of the turn, so an operator who takes
  // over while the model is still thinking is obeyed by the turn already in
  // flight instead of being talked over one last time.
  const handoverTurn = handedOver && modeBefore === "auto";
  if (getMode(conversation.id) === "manual" && !handoverTurn) {
    record({
      type: "turn",
      turnId: `manual-${Date.now()}`,
      conversationId: conversation.id,
      waId: conversation.waId,
      name: "held back — manual mode",
      summary: summarise(reply),
    });
    flagForAttention(conversation.id, "Manual mode — the guest is waiting");
    return;
  }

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
    return;
  }

  markProgress(conversation.id, "tenant_contacted");
  // Writing to the guest after the repair was confirmed is the follow-up the
  // brief insists on: a case is not done until the guest has been told.
  if (getAgentState(conversation.id).progress.repair_confirmed) {
    markProgress(conversation.id, "followed_up");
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
  const received =
    message.kind !== "media"
      ? "we have your message"
      : message.media?.transcription
        ? "we have your voice message"
        : "we have your photo";
  return (
    `${greeting} — ${received} and someone from the Arbio team will be with you shortly. ` +
    `(Automated acknowledgement; the support agent is not available right now.)`
  );
}
