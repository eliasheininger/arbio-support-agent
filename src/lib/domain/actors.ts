/**
 * Whose move is it?
 *
 * The dashboard colours a conversation by who it is waiting on — orange for a
 * person, blue for the agent — and that judgement has to be the same wherever
 * it is drawn. Keeping it here rather than in the navigation means the list,
 * a future inbox count and anything else asking the question get one answer.
 */

import type { Conversation } from "./types";

/**
 * Does this case need a person right now?
 *
 * Four ways it can, and they are all things nobody but a human can clear:
 *
 *   - an approval is on the gate
 *   - the agent handed over and nobody has said they have it
 *   - a task was given to a person and is still open
 *   - the agent is off the conversation and the guest is waiting
 *
 * That last one only counts in manual mode. On auto the agent answers, so a
 * guest who spoke last is the agent's problem, not a person's — treating it
 * as human work would paint the whole list orange and the colour would stop
 * meaning anything.
 */
export function humanWorkPending(conversation: Conversation): boolean {
  if (conversation.status === "closed") return false;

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

  if (conversation.mode === "manual") {
    if (conversation.closeSuggestion) return true;
    const last = conversation.messages[conversation.messages.length - 1];
    if (last?.author === "tenant") return true;
  }

  return false;
}

/** Is the agent carrying out work of its own on this case? */
export function agentWorkRunning(conversation: Conversation): boolean {
  return conversation.activeActions.some(
    (action) => action.executor === "agent" && action.status === "in_progress",
  );
}
