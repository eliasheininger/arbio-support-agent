/**
 * The operator's moves on the case itself: who answers it, and whether it is
 * over.
 *
 * Mode lives on the server because the agent does. It used to be a value in
 * the dashboard's React state, which meant the webhook never saw it: an
 * operator took a conversation over and the agent carried on replying
 * underneath them, and a reload put the conversation back on Agent Mode
 * without telling anyone. Writing it here is what makes the handover real.
 *
 * Closing is the same argument from the other side. The agent may close a
 * case it is running; it may not close one a person has taken, so in manual
 * mode `close_case` leaves a suggestion and this route is how the answer
 * comes back.
 */

import { after, type NextRequest } from "next/server";

import { maybeLearnPlaybook } from "@/lib/agent/learner";
import {
  acknowledgeHandover,
  closeCase,
  ensureStateLoaded,
  dismissCloseSuggestion,
  getAgentState,
  reopenCase,
  setMode,
} from "@/lib/agent/state";
import { getConversation } from "@/lib/conversations/store";

interface CaseBody {
  conversationId?: unknown;
  /** Hand the conversation to a person, or give it back to the agent. */
  mode?: unknown;
  /** Close the case. Refused while anything is still open. */
  close?: unknown;
  /** Put a closed case back in play. */
  reopen?: unknown;
  /** "Not yet": clear the agent's suggestion and leave the case open. */
  dismissClose?: unknown;
  /** "I've got it": take the handover card down, keep the conversation. */
  acknowledgeHandover?: unknown;
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: CaseBody;
  try {
    body = (await request.json()) as CaseBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  await ensureStateLoaded();

  const conversationId =
    typeof body.conversationId === "string" ? body.conversationId.trim() : "";
  if (!conversationId) {
    return Response.json(
      { error: "conversationId is required" },
      { status: 400 },
    );
  }

  // The dashboard falls back to seeded conversations when the store is empty,
  // and those ids belong to nothing. Refusing them beats quietly minting agent
  // state for a case that does not exist.
  if (!(await getConversation(conversationId))) {
    return Response.json({ error: "no such conversation" }, { status: 404 });
  }

  // Closing runs first and alone. The card's primary button closes the case
  // *and* hands it back to the agent; if the close is refused, the mode must
  // not have moved either, or the operator is left holding a conversation the
  // dashboard has already given away.
  if (body.close === true) {
    const outcome = closeCase(conversationId);
    if (!outcome.closed) {
      // Well formed, wrong moment — 409 rather than 400.
      return Response.json(
        { error: `cannot close yet: ${outcome.reason}`, why: outcome.reason },
        { status: 409 },
      );
    }
    // Drafts a playbook for review if this case had no written process. After
    // the response, because it is a model call nobody is waiting for.
    after(() => maybeLearnPlaybook(conversationId));
  }

  if (body.reopen === true) {
    reopenCase(conversationId);
  }

  if (body.mode === "auto" || body.mode === "manual") {
    setMode(conversationId, body.mode);
  }

  if (body.dismissClose === true) {
    dismissCloseSuggestion(conversationId);
  }

  if (body.acknowledgeHandover === true) {
    acknowledgeHandover(conversationId);
  }

  return Response.json({ agent: getAgentState(conversationId) });
}
