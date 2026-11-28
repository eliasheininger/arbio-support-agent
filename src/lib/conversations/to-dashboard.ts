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

import type { AgentState, ProgressKey } from "@/lib/agent/state";
import { localTimestamp } from "@/lib/time";
import type {
  ActiveAction,
  ApprovalRequest,
  Conversation as DashboardConversation,
  Message as DashboardMessage,
  ResolutionStep,
} from "@/lib/domain/types";
import {
  photoUrl,
  type Conversation as StoredConversation,
  type DeliveryStatus,
  type Message as StoredMessage,
  type Transcription,
} from "./types";

/** Shown when no booking matches the number. */
const UNKNOWN = "Not linked yet";

/** "27 Nov – 01 Dec", from the dataset's ISO dates. */
function formatStay(booking: ResolvedBooking | null | undefined) {
  if (!booking?.arrivalDate || !booking.departureDate) return undefined;
  const day = (iso: string) => {
    const [, month, date] = iso.split("-");
    const months = [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ];
    return `${date} ${months[Number(month) - 1] ?? month}`;
  };
  return `${day(booking.arrivalDate)} – ${day(booking.departureDate)}`;
}

/**
 * The checklist, driven by what has actually happened.
 *
 * Each step maps to a milestone the system records for itself — a tool that
 * ran, a message that went out, an event that arrived — rather than to
 * anything the agent claims. A step is ticked because the work happened, not
 * because the model said it did.
 */
const RESOLUTION_STEPS: { label: string; key: ProgressKey }[] = [
  { label: "Investigate Issue", key: "investigated" },
  { label: "Contact Tenant", key: "tenant_contacted" },
  { label: "Dispatch Vendor", key: "vendor_dispatched" },
  { label: "Confirm Repair", key: "repair_confirmed" },
  { label: "Follow Up With Guest", key: "followed_up" },
  { label: "Close Ticket", key: "closed" },
];

function resolutionSteps(agent: AgentState | undefined): ResolutionStep[] {
  const progress = agent?.progress ?? {};
  return RESOLUTION_STEPS.map(({ label, key }) => ({
    id: key,
    label,
    done: Boolean(progress[key]),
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

function voiceBody(message: StoredMessage, transcription: Transcription): string {
  switch (transcription.state) {
    case "pending":
      return "[transcribing…]";
    case "failed":
      return `[could not be transcribed: ${transcription.error ?? "unknown reason"}]`;
    case "done":
      return message.text ?? "";
  }
}

/** Stands in for media that cannot be shown, and says why where that is known. */
function mediaPlaceholder(media: StoredMessage["media"]): string {
  const isPhoto = media?.mimeType?.startsWith("image/");
  const label = media?.filename ?? (isPhoto ? "photo" : "file");
  return media?.stored?.state === "failed"
    ? `[${label} could not be saved: ${media.stored.error}]`
    : `[${label}]`;
}

function toMessage(message: StoredMessage): DashboardMessage {
  const base = {
    id: message.id,
    // The dashboard has no "system" voice yet; those read as the agent.
    author: message.author === "system" ? ("agent" as const) : message.author,
    sentAt: toLocalIso(message.createdAt),
    status: toDeliveryStatus(message.status),
  };

  const transcription = message.media?.transcription;
  if (transcription) {
    return { ...base, kind: "text", voice: true, body: voiceBody(message, transcription) };
  }

  if (message.kind === "media") {
    const caption = message.media?.caption;
    const url = photoUrl(message);
    if (url) {
      return { ...base, kind: "image", url, alt: caption ?? "Photo sent by the guest", caption };
    }
    // A photo that is still being saved, could not be, or predates saving; or a
    // file, which is not saved at all. Say that something was sent.
    const placeholder = mediaPlaceholder(message.media);
    return { ...base, kind: "text", body: caption ? `${placeholder} ${caption}` : placeholder };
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

/** The transcript route attaches what the agent is waiting on and doing. */
export interface ResolvedBooking {
  reservationId: string;
  property: string | null;
  guestName: string | null;
  arrivalDate: string | null;
  departureDate: string | null;
  stayStatus: string;
}

export type StoredConversationWithAgent = StoredConversation & {
  agent?: AgentState;
  booking?: ResolvedBooking | null;
};

function toApproval(
  agent: AgentState | undefined,
): ApprovalRequest | undefined {
  // Only one card at a time. A queue of them would turn the thread into a
  // backlog, and the operator should answer the open question first.
  const pending = agent?.approvals.find((a) => a.status === "pending");
  if (!pending) return undefined;
  return {
    id: pending.id,
    action: pending.action,
    subject: pending.subject,
    title: pending.title,
    rationale: pending.rationale,
    party: pending.party,
    channel: pending.channel,
    facts: pending.facts,
    status: "pending",
  };
}

function toActiveActions(agent: AgentState | undefined): ActiveAction[] {
  return (agent?.actions ?? []).map((action) => ({
    id: action.id,
    action: action.action,
    executor: action.executor,
    channel: action.channel,
    contact: action.contact,
    label: action.label,
    outcomeLabel: action.outcomeLabel,
    detail: action.detail,
    update: action.update,
    startedAt: toLocalIso(action.startedAt),
    completedAt: action.completedAt
      ? toLocalIso(action.completedAt)
      : undefined,
    status: action.status,
  }));
}

export function toDashboardConversation(
  stored: StoredConversationWithAgent,
): DashboardConversation {
  const messages = stored.messages.map(toMessage);
  const last = stored.messages[stored.messages.length - 1];
  const awaitingReply = last?.direction === "inbound";

  // Needing attention means a person has to do something: an approval is
  // waiting, or the agent handed over. Not simply "the guest spoke last" —
  // the agent answers on its own, so that would mark everything.
  const needsAttention = stored.agent?.needsAttention ?? false;
  const closed = Boolean(stored.agent?.closedAt);

  return {
    id: stored.id,
    waId: stored.waId,
    title: stored.profileName ?? `+${stored.waId}`,
    status: closed ? "closed" : needsAttention ? "needs_attention" : "ongoing",
    unread: !closed && (needsAttention || awaitingReply),
    // Read from the agent state rather than assumed: the handover is a
    // server-side fact now, so it survives a reload and the agent obeys it.
    mode: stored.agent?.mode ?? "auto",
    details: {
      property: stored.booking?.property ?? UNKNOWN,
      tenantName:
        stored.booking?.guestName ?? stored.profileName ?? `+${stored.waId}`,
      checkInOut: formatStay(stored.booking) ?? UNKNOWN,
    },
    messages,
    approval: toApproval(stored.agent),
    closeSuggestion: stored.agent?.closeSuggestion,
    handover: stored.agent?.handover,
    activeActions: toActiveActions(stored.agent),
    resolution: resolutionSteps(stored.agent),
  };
}
