/**
 * Recording what came of an approved action.
 *
 * An action starts when a human approves it and finishes when a human knows
 * how it went — somebody phoned the plumber and was told a time. Nothing in
 * the system can discover that on its own, so until there is an event channel
 * for vendors and devices, the operator records it here.
 *
 * The outcome is relayed to the guest verbatim. An operator who writes
 * "arriving at 16:00" has committed Arbio to 16:00, and the agent paraphrasing
 * that into something friendlier is how a promise drifts.
 */

import type { NextRequest } from "next/server";

import {
  completeAction,
  ensureStateLoaded,
  findAction,
  markProgress,
  takeOverAction,
} from "@/lib/agent/state";
import { getConversation } from "@/lib/conversations/store";
import { sendText } from "@/lib/whatsapp";

interface CompleteBody {
  actionId?: unknown;
  update?: unknown;
  status?: unknown;
  notifyGuest?: unknown;
  /** Move an action the agent was waiting on onto a person's desk. */
  takeOver?: unknown;
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: CompleteBody;
  try {
    body = (await request.json()) as CompleteBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  await ensureStateLoaded();

  const actionId = typeof body.actionId === "string" ? body.actionId : "";
  const update = typeof body.update === "string" ? body.update.trim() : "";
  if (
    body.status !== undefined &&
    body.status !== "done" &&
    body.status !== "failed" &&
    body.status !== "cancelled"
  ) {
    return Response.json(
      { error: 'status must be "done", "failed", or "cancelled"' },
      { status: 400 },
    );
  }
  const status = body.status ?? "done";
  // Cancelling a task is internal by default so an operator note like
  // "Cancelled by operator" is not forwarded verbatim to the guest unless
  // notifyGuest is explicitly set to true.
  const notifyGuest =
    status === "cancelled"
      ? body.notifyGuest === true
      : body.notifyGuest !== false;

  if (!actionId) {
    return Response.json({ error: "actionId is required" }, { status: 400 });
  }

  // Taking over is not an outcome, so it is handled before the outcome is
  // demanded: the operator is saying "I will chase this", not "here is what
  // they said". The guest is told nothing — from their side nothing changed.
  if (body.takeOver === true) {
    const taken = takeOverAction(actionId);
    if (!taken) {
      return Response.json({ error: "no such action" }, { status: 404 });
    }
    return Response.json({ action: taken });
  }

  if (!update) {
    return Response.json(
      { error: "update is required — the outcome is the point" },
      { status: 400 },
    );
  }

  const existing = findAction(actionId);
  if (!existing) {
    return Response.json({ error: "no such action" }, { status: 404 });
  }
  const canTransition =
    status === "cancelled"
      ? existing.status === "in_progress" || existing.status === "done"
      : existing.status === "in_progress";
  if (!canTransition) {
    return Response.json({ action: existing, alreadyFinished: true });
  }

  const action = completeAction(actionId, update, status);
  if (!action) {
    return Response.json({ error: "could not complete" }, { status: 409 });
  }

  if (action.action === "dispatch_vendor" && status === "done") {
    markProgress(action.conversationId, "vendor_dispatched");
  }

  const conversation = await getConversation(action.conversationId);
  let told = false;

  if (conversation && notifyGuest) {
    const sent = await sendText({
      waId: conversation.waId,
      body: update,
      // The operator wrote these words, so the transcript says so.
      author: "operator",
    });
    told = sent.ok;
    if (!sent.ok) {
      console.error(
        `[actions] telling ${conversation.waId} failed (${sent.code}): ${sent.error}`,
      );
    }
  }

  return Response.json({ action, guestNotified: told });
}
