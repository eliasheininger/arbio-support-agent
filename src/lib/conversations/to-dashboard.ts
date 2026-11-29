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

import type { AgentState, StoredToolStep } from "@/lib/agent/state";
import { PROGRESS_TOOL } from "@/lib/agent/tools/types";
import { localTimestamp } from "@/lib/time";
import type {
  ActiveAction,
  AgentStep,
  ApprovalRequest,
  CasePhase,
  Conversation as DashboardConversation,
  Message as DashboardMessage,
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

function toAgentStep(step: StoredToolStep): AgentStep {
  return {
    id: step.id,
    tool: step.tool,
    runningTitle: step.runningTitle,
    doneTitle: step.doneTitle,
    description: step.description,
    status: step.status,
    startedAt: toLocalIso(step.startedAt),
    completedAt: step.completedAt ? toLocalIso(step.completedAt) : undefined,
  };
}

function toAgentSteps(agent: AgentState | undefined): AgentStep[] {
  return (agent?.steps ?? []).map(toAgentStep);
}

/**
 * The current issue's stages, each with the tool calls made while it was
 * current.
 *
 * A call belongs to the latest stage at or before its position (`fromStep`
 * — by position, not by time; see there). The first stage a case gets starts
 * at position 0, so the lookups made before the agent named it land in it.
 *
 * Only the latest issue is returned. Once a closed case picks up something
 * new, the old issue's stages — "Closed" included — have done their job;
 * they stay stored, and the conversation still shows every message.
 *
 * A successful `update_progress` is left out: the stage row it created is
 * that call, and listing it again under itself says nothing. A failed one
 * stays, because an operator should see the agent tried.
 */
export function toCasePhases(agent: AgentState | undefined): CasePhase[] {
  const phases = agent?.phases ?? [];
  if (phases.length === 0) return [];

  const buckets: StoredToolStep[][] = phases.map(() => []);
  (agent?.steps ?? []).forEach((step, position) => {
    if (step.tool === PROGRESS_TOOL && step.status !== "error") return;
    let index = -1;
    for (let i = 0; i < phases.length; i += 1) {
      if (phases[i].fromStep <= position) index = i;
    }
    // Before every stage: only on a case that was closed before it had any,
    // and those calls belong to that earlier issue, not this one.
    if (index >= 0) buckets[index].push(step);
  });

  // Inline rather than imported: this module runs in the browser, and the
  // state module it would come from does not.
  const issue = phases.at(-1)?.issue ?? 1;
  return phases.flatMap((phase, i) =>
    phase.issue === issue
      ? [
          {
            id: phase.id,
            title: phase.title,
            status: phase.status,
            kind: phase.kind,
            startedAt: toLocalIso(phase.startedAt),
            completedAt: phase.completedAt
              ? toLocalIso(phase.completedAt)
              : undefined,
            steps: buckets[i].map(toAgentStep),
          },
        ]
      : [],
  );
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
    urgent: pending.urgent,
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
    party: action.party,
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
    title:
      stored.agent?.title ||
      stored.booking?.guestName ||
      stored.profileName ||
      `+${stored.waId}`,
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
    steps: toAgentSteps(stored.agent),
    phases: toCasePhases(stored.agent),
  };
}
