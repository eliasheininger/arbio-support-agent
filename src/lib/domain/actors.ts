/**
 * Whose move is it?
 *
 * The dashboard colours a conversation by who it is waiting on — orange for a
 * person, blue for the agent — and that judgement has to be the same wherever
 * it is drawn. Keeping it here rather than in the navigation means the list,
 * its sections, a future inbox count and anything else asking the question
 * get one answer.
 *
 * The rule matches the dots everywhere else (see `ActorDot`): the colour says
 * whose move it is, a still dot says it is waiting on that side, and a pulse
 * says it is happening now — or, for a person, that it cannot wait.
 */

import type { Conversation, ConversationStatus } from "./types";

/**
 * Does this case need a person right now?
 *
 * Any of these, and all are things nobody but a human can clear:
 *
 *   - the server flagged it: an approval, a task on someone's desk, a
 *     handover, a close suggestion, or the agent asking for a person
 *   - an approval is on the gate
 *   - the agent handed over and nobody has said they have it
 *   - a task was given to a person and is still open
 *   - the agent suggested closing and nobody has answered
 *   - the agent is off the conversation and the guest is waiting
 *
 * The server's flag comes first so the dot and the Need Attention section can
 * never disagree. The rest repeat what the flag covers, from the conversation
 * as the operator sees it, so a decision made on screen shows before the next
 * poll brings the flag back.
 *
 * The guest waiting only counts in manual mode. On auto the agent answers, so
 * a guest who spoke last is the agent's move, not a person's — treating it as
 * human work would paint the whole list orange and the colour would stop
 * meaning anything.
 */
export function humanWorkPending(conversation: Conversation): boolean {
  if (conversation.status === "closed") return false;
  if (conversation.status === "needs_attention") return true;

  if (conversation.approval?.status === "pending") return true;
  if (conversation.handover && !conversation.handover.acknowledgedAt) {
    return true;
  }
  if (
    conversation.activeActions.some(
      (action) =>
        action.executor === "human" && action.status === "in_progress",
    )
  ) {
    return true;
  }
  if (conversation.closeSuggestion) return true;

  return (
    conversation.mode === "manual" &&
    conversation.messages.at(-1)?.author === "tenant"
  );
}

/**
 * Does the person's move also not wait?
 *
 * An approval holds the case until somebody decides, and an urgent handover
 * says so in its own words. Both pulse on their cards, so they pulse in the
 * list too. Everything else on a person's desk is waiting, not burning.
 */
export function humanWorkUrgent(conversation: Conversation): boolean {
  if (!humanWorkPending(conversation)) return false;
  if (conversation.approval?.status === "pending") return true;
  const handover = conversation.handover;
  return Boolean(
    handover && !handover.acknowledgedAt && handover.urgency === "urgent",
  );
}

/**
 * Which section of the list a conversation belongs in.
 *
 * Need Attention is exactly the set `humanWorkPending` is true for, so an
 * orange dot never sits under Ongoing and a row under Need Attention is never
 * blue.
 */
export function attentionStatus(conversation: Conversation): ConversationStatus {
  if (conversation.status === "closed") return "closed";
  return humanWorkPending(conversation) ? "needs_attention" : "ongoing";
}

/**
 * When the guest's unanswered message was sent, if the agent owes the reply.
 *
 * The guest spoke last and the agent holds the conversation. Not in manual
 * mode, where the reply is a person's, and not on a closed case. A pending
 * approval does not stop it — the agent still answers the guest while the
 * decision waits.
 */
export function agentReplyOwedSince(
  conversation: Conversation,
): string | undefined {
  if (conversation.status === "closed") return undefined;
  if (conversation.mode !== "auto") return undefined;
  const last = conversation.messages.at(-1);
  return last?.author === "tenant" ? last.sentAt : undefined;
}

/** Is the agent carrying out work of its own on this case? */
export function agentWorkRunning(conversation: Conversation): boolean {
  return conversation.activeActions.some(
    (action) => action.executor === "agent" && action.status === "in_progress",
  );
}

export interface ConversationMark {
  actor: "human" | "agent";
  state: "waiting" | "running";
  /** What the dot means, for a screen reader. */
  label: string;
}

/**
 * The dot beside a conversation in the list, or none.
 *
 * `replying` is whether the agent is writing its answer right now — the same
 * signal that draws the typing dots in the thread. It is passed in rather
 * than worked out here because it depends on the clock.
 *
 *   orange, pulsing   a person, and it cannot wait
 *   orange, still     a person
 *   blue, pulsing     the agent is replying, or carrying out approved work
 *   blue, still       the agent owes a reply it has not produced in time
 *   none              the next move is the guest's, or someone outside
 */
export function conversationMark(
  conversation: Conversation,
  replying: boolean,
): ConversationMark | null {
  if (humanWorkPending(conversation)) {
    return humanWorkUrgent(conversation)
      ? { actor: "human", state: "running", label: "Urgent, waiting on you" }
      : { actor: "human", state: "waiting", label: "Waiting on you" };
  }
  if (conversation.status === "closed") return null;

  if (replying && agentReplyOwedSince(conversation)) {
    return { actor: "agent", state: "running", label: "The agent is replying" };
  }
  if (agentWorkRunning(conversation)) {
    return {
      actor: "agent",
      state: "running",
      label: "The agent is working on this",
    };
  }
  if (agentReplyOwedSince(conversation)) {
    return { actor: "agent", state: "waiting", label: "The agent owes a reply" };
  }
  return null;
}
