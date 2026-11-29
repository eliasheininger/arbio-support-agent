/**
 * Things that happen to a case from outside the conversation.
 *
 * SITUATIONS.md is a timeline, not a chat log: a lock reports 5% battery, a
 * technician says the part arrives Monday, the building management sends an
 * email. None of that is a guest message, and until it can arrive the agent
 * only ever wakes when a tenant types.
 *
 * This is that channel. The simulator posts to it; a vendor integration or a
 * mail poller would post to the same place.
 */

import type { NextRequest } from "next/server";

import {
  completeAction,
  ensureStateLoaded,
  findAction,
  markProgress,
  openActionFor,
  recordEvent,
  type ProgressKey,
} from "@/lib/agent/state";
import { getConversation, listConversations } from "@/lib/conversations/store";
import { sendText } from "@/lib/whatsapp";

interface EventBody {
  conversationId?: unknown;
  waId?: unknown;
  type?: unknown;
  summary?: unknown;
  source?: unknown;
  /** Relay this to the guest. Defaults to true for anything they should know. */
  tellGuest?: unknown;
  guestMessage?: unknown;
  /** The action this answers. Inferred from `type` when left out. */
  actionId?: unknown;
}

/** Which milestone, if any, an event completes. */
const PROGRESS_BY_TYPE: Record<string, ProgressKey> = {
  repair: "repair_confirmed",
  vendor: "vendor_dispatched",
};

/**
 * Which open action an event of this kind is the answer to.
 *
 * A vendor writing back is the end of the dispatch that asked them, not a
 * fact sitting next to it. Without this the action stayed "in progress"
 * after its own answer had arrived.
 */
const ANSWERS_ACTION: Record<string, string> = {
  vendor: "dispatch_vendor",
  booking: "change_booking",
};

export async function POST(request: NextRequest): Promise<Response> {
  let body: EventBody;
  try {
    body = (await request.json()) as EventBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  const type = typeof body.type === "string" ? body.type.trim() : "";
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  if (!type || !summary) {
    return Response.json(
      { error: "type and summary are required" },
      { status: 400 },
    );
  }

  await ensureStateLoaded();

  // Addressed either way round: a device knows the flat, a vendor knows who
  // they were called about.
  let conversationId =
    typeof body.conversationId === "string" ? body.conversationId : "";
  if (!conversationId && typeof body.waId === "string") {
    const match = (await listConversations()).find(
      (candidate) => candidate.waId === body.waId,
    );
    conversationId = match?.id ?? "";
  }
  if (!conversationId) {
    return Response.json(
      { error: "no conversation for that id or waId" },
      { status: 404 },
    );
  }

  const event = recordEvent(conversationId, {
    type,
    summary,
    source: typeof body.source === "string" ? body.source : undefined,
  });

  const milestone = PROGRESS_BY_TYPE[type];
  if (milestone) markProgress(conversationId, milestone);

  // The reply the agent said it was waiting for. Closing it here is what
  // makes "the agent is handling it" true rather than a label that never
  // changes: the work the agent started, the agent finishes.
  const answered =
    typeof body.actionId === "string"
      ? findAction(body.actionId)
      : ANSWERS_ACTION[type]
        ? openActionFor(conversationId, ANSWERS_ACTION[type])
        : undefined;
  const closed =
    answered && answered.status === "in_progress"
      ? completeAction(answered.id, summary)
      : undefined;

  // Telling the guest is the point of most of these. The wording is the
  // event's own, so nothing is invented on top of what was reported.
  const tellGuest = body.tellGuest !== false;
  const guestMessage =
    typeof body.guestMessage === "string" && body.guestMessage.trim()
      ? body.guestMessage.trim()
      : summary;

  let told = false;
  if (tellGuest) {
    const conversation = await getConversation(conversationId);
    if (conversation) {
      const sent = await sendText({
        waId: conversation.waId,
        body: guestMessage,
        author: "agent",
      });
      told = sent.ok;
      if (!sent.ok) {
        console.error(
          `[events] telling ${conversation.waId} failed (${sent.code}): ${sent.error}`,
        );
      }
    }
  }

  return Response.json({
    event,
    guestNotified: told,
    closedAction: closed ?? null,
  });
}
