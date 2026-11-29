/**
 * The transcript, for the dashboard and the simulator.
 *
 * Returns every conversation with its full message list. That is fine at
 * hackathon scale and wrong at any other — the dashboard will want pagination
 * and a single-conversation endpoint.
 */

import { connection } from "next/server";

import { resolveConversationBooking } from "@/lib/agent/booking";
import { ensureStateLoaded, getAgentState } from "@/lib/agent/state";
import { getUnit } from "@/lib/arbio/queries";
import { listConversations } from "@/lib/conversations/store";
import { serviceWindow } from "@/lib/conversations/types";
import { isSimulatedConversation, resolveConfig } from "@/lib/whatsapp";

/** The stay behind a conversation, flattened to what the context panel shows. */
function bookingFor(conversationId: string, waId: string) {
  const match = resolveConversationBooking(conversationId, waId);
  if (!match) return null;
  const unit = match.unitId ? getUnit(match.unitId) : undefined;
  return {
    reservationId: match.reservationId,
    property: unit?.name ?? match.listingName ?? null,
    guestName: match.guestName ?? null,
    arrivalDate: match.arrivalDate ?? null,
    departureDate: match.departureDate ?? null,
    stayStatus: match.stayStatus,
  };
}

export async function GET(): Promise<Response> {
  // Cache Components is enabled (next.config.ts), so a GET handler is
  // prerendered unless it declares that it needs a request. Reading the store
  // (memory or Postgres) is invisible to Next, so say so explicitly — without
  // this the route is built once and serves a frozen, empty transcript.
  await connection();
  // Case state lives in memory and is filled from Postgres on first use. A
  // cold process that skipped this would serve every ticket as open.
  await ensureStateLoaded();

  const config = resolveConfig();
  const conversations = (await listConversations()).map((conversation) => ({
    ...conversation,
    serviceWindow: serviceWindow(conversation),
    // Whether every message the tenant sent came from the simulator. The
    // simulator shows only these; the dashboard shows real and simulated alike.
    simulated: isSimulatedConversation(conversation),
    // What the agent is waiting on and what it is doing. The dashboard needs
    // it beside the messages; fetching it separately would let the two drift.
    agent: getAgentState(conversation.id),
    // Resolved here because the dashboard runs in the browser and the
    // dataset is on disk. Without it the context panel can only say
    // "Not linked yet" about a guest whose booking we can see perfectly well.
    booking: bookingFor(conversation.id, conversation.waId),
  }));

  return Response.json({
    mode: config.mode,
    businessPhoneNumber: config.displayPhoneNumber,
    conversations,
  });
}
