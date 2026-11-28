/**
 * Stored conversations, as the dashboard needs them.
 *
 * The store speaks WhatsApp: wa_ids, delivery receipts, the 24-hour window.
 * The dashboard speaks tickets: a title, a property, an approval waiting on a
 * human. This maps the first onto the second and is explicit about the gap —
 * several things the dashboard shows simply have no source yet, and are
 * marked as unknown rather than invented.
 *
 * Temporary by design. Once the two models are reconciled this adapter is
 * where the seam is, so there is one file to delete rather than a dozen call
 * sites to unpick.
 */

import { localTimestamp } from "@/lib/time";
import type {
  Conversation as DashboardConversation,
  Message as DashboardMessage,
  ResolutionStep,
} from "@/lib/domain/types";
import type {
  Conversation as StoredConversation,
  DeliveryStatus,
  Message as StoredMessage,
} from "./types";

/** Shown until a property and booking lookup exists. */
const UNKNOWN = "Not linked yet";

/** The checklist every ticket starts with. Nothing drives these yet. */
const RESOLUTION_STEPS = [
  "Investigate Issue",
  "Contact Tenant",
  "Dispatch Vendor",
  "Confirm Repair",
  "Follow Up With Guest",
  "Close Ticket",
];

function resolutionSteps(): ResolutionStep[] {
  return RESOLUTION_STEPS.map((label) => ({
    id: label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    label,
    done: false,
  }));
}

/**
 * Delivery state, collapsed to what the thread draws.
 *
 * `delivered` and `read` are richer than the dashboard currently shows; they
 * land as "sent" rather than being dropped, so adding ticks later is a change
 * to the renderer, not to the data.
 */
function toDeliveryStatus(status: DeliveryStatus): DashboardMessage["status"] {
  if (status === "failed") return "failed";
  if (status === "pending") return "sending";
  return "sent";
}

/**
 * The store writes UTC (`toISOString`). The thread reads the clock straight
 * off the string, so convert to the viewer's local wall time first — otherwise
 * every message is stamped an hour or more out.
 */
function toLocalIso(iso: string): string {
  return localTimestamp(new Date(iso));
}

function toMessage(message: StoredMessage): DashboardMessage {
  const base = {
    id: message.id,
    // The dashboard has no "system" voice yet; those read as the agent.
    author: message.author === "system" ? ("agent" as const) : message.author,
    sentAt: toLocalIso(message.createdAt),
    status: toDeliveryStatus(message.status),
  };

  // Media arrives as a provider id, not a URL — the binary is fetched
  // separately and nothing does that yet. Show that something was sent
  // rather than rendering a broken image.
  if (message.kind === "media") {
    return {
      ...base,
      kind: "text",
      body: message.media?.caption ?? "[photo]",
    };
  }

  if (message.kind === "location") {
    return { ...base, kind: "text", body: "[location]" };
  }

  return {
    ...base,
    kind: "text",
    body: message.text ?? "[unsupported message]",
  };
}

export function toDashboardConversation(
  stored: StoredConversation,
): DashboardConversation {
  const messages = stored.messages.map(toMessage);
  const last = stored.messages[stored.messages.length - 1];
  // Waiting on us if the tenant spoke last. A read marker would be better,
  // but nothing records one yet.
  const awaitingReply = last?.direction === "inbound";

  return {
    id: stored.id,
    waId: stored.waId,
    title: stored.profileName ?? `+${stored.waId}`,
    status: awaitingReply ? "needs_attention" : "ongoing",
    unread: awaitingReply,
    mode: "auto",
    details: {
      property: UNKNOWN,
      tenantName: stored.profileName ?? `+${stored.waId}`,
      checkInOut: UNKNOWN,
    },
    messages,
    activeActions: [],
    resolution: resolutionSteps(),
  };
}
