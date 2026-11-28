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

import type { AgentState } from "@/lib/agent/state";
import { localTimestamp } from "@/lib/time";
import type {
  ActiveAction,
  ApprovalRequest,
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

/** The transcript route attaches what the agent is waiting on and doing. */
export type StoredConversationWithAgent = StoredConversation & {
  agent?: AgentState;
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

  return {
    id: stored.id,
    waId: stored.waId,
    title: stored.profileName ?? `+${stored.waId}`,
    status: needsAttention ? "needs_attention" : "ongoing",
    unread: needsAttention || awaitingReply,
    mode: "auto",
    details: {
      property: UNKNOWN,
      tenantName: stored.profileName ?? `+${stored.waId}`,
      checkInOut: UNKNOWN,
    },
    messages,
    approval: toApproval(stored.agent),
    activeActions: toActiveActions(stored.agent),
    resolution: resolutionSteps(),
  };
}
