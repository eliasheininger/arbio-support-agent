/**
 * The nouns of the support dashboard.
 *
 * These types are the contract the UI binds to. Everything the dashboard
 * draws is a recorded conversation mapped onto these shapes by
 * `src/lib/conversations/to-dashboard.ts` — that adapter is the only producer,
 * so the components never see the gateway's own vocabulary.
 */

/** Which bucket a conversation sits in, in the left-hand navigation. */
export type ConversationStatus = "needs_attention" | "ongoing" | "closed";

/**
 * Who produced a message.
 *
 * `operator` is a human from Arbio taking over the conversation; it renders
 * like the agent but is attributed to a person.
 */
export type MessageAuthor = "tenant" | "agent" | "operator";

interface MessageBase {
  id: string;
  author: MessageAuthor;
  /** ISO 8601. Rendered as a local time next to the bubble. */
  sentAt: string;
  /**
   * Delivery state for messages we sent. Absent on inbound ones. A failure
   * is shown rather than swallowed — an operator who thinks they replied and
   * did not is the worst outcome this screen can produce.
   */
  status?: "sending" | "sent" | "failed";
}

export interface TextMessage extends MessageBase {
  kind: "text";
  body: string;
  /** Spoken, not typed: the body is an automatic transcription, or says why there is none. */
  voice?: boolean;
}

export interface ImageMessage extends MessageBase {
  kind: "image";
  url: string;
  alt: string;
  /** What the sender wrote under the photo. */
  caption?: string;
}

export type Message = TextMessage | ImageMessage;

/** A row in the fact table of an approval request. */
export interface ApprovalFact {
  label: string;
  value: string;
}

/**
 * A gated action the agent proposes but may not execute.
 *
 * See docs/human-in-the-loop.md — anything that costs money, dispatches a
 * person or makes a promise to a tenant stops here and waits for an operator.
 */
export interface ApprovalRequest {
  id: string;
  /** The tool the agent wants to call, e.g. `request_vendor`. */
  action: string;
  /**
   * What the action is about, in the tenant's words — "Plumber", "Locksmith".
   * Held separately from `title` so the confirmation sent to the guest can be
   * composed rather than parsed back out of a sentence.
   */
  subject: string;
  /** Operator-facing headline, e.g. `Agent wants to contact "Plumber"`. */
  title: string;
  /** The agent's reasoning, in plain language. */
  rationale: string;
  /**
   * The party the action involves, when there is one — the technician being
   * sent, the owner being written to, the flat being offered. Optional
   * because plenty of gated actions have no counterparty: a refund, a late
   * check-out. The card simply leaves the row out.
   */
  party?: {
    name: string;
    /** A second line: "4.8 km away", "out of office until Monday". */
    detail?: string;
    /** The number to ring or the address to write to. */
    contact?: string;
    avatarUrl?: string;
  };
  /** Set when reaching the party is a choice, because it decides who acts. */
  channel?: "phone" | "email";
  facts: ApprovalFact[];
  status: "pending" | "approved" | "declined" | "withdrawn";
}

/**
 * Something the agent is doing right now, after an operator let it through.
 *
 * An approved action is not an instant one — a plumber has to be reached, a
 * refund has to clear. This is what the operator sees in the meantime, so an
 * approval does not simply vanish with nothing to show for it.
 */
export type ActiveActionStatus = "in_progress" | "done" | "failed" | "cancelled";

/**
 * Who has to do the work.
 *
 * `agent` means it is being handled and the operator waits. `human` means it
 * is on their desk — a call nobody but a person can make. The two are drawn
 * differently, because "in progress" and "your move" are not the same thing.
 */
export type ActionExecutor = "agent" | "human";

export interface ActiveAction {
  id: string;
  /** The tool that was approved, e.g. `request_vendor`. */
  action: string;
  executor: ActionExecutor;
  channel?: "phone" | "email";
  /** The number to ring, or the address written to. */
  contact?: string;
  /** Operator-facing line while it runs, e.g. "Contacting plumber". */
  label: string;
  /**
   * Replaces `label` once the action settles, e.g. "Contacted plumber".
   * Held rather than derived so each tool can word its own outcome.
   */
  outcomeLabel?: string;
  /** Supporting detail, e.g. "Müller Sanitär · 4.8 km away". */
  detail?: string;
  /** Who is being called or written to, e.g. Müller Sanitär, "4.8 km away". */
  party?: { name: string; detail?: string };
  /**
   * What came back, e.g. "Arriving in about 30 minutes". This is the part
   * worth reading — the reason an operator looks at a finished action at all.
   */
  update?: string;
  startedAt: string;
  completedAt?: string;
  status: ActiveActionStatus;
}

export type AgentStepStatus = "running" | "done" | "error";

/**
 * One tool call the agent is making or has made while working the case.
 *
 * Shown in the right-hand Activity panel: `runningTitle` while executing,
 * then `doneTitle` (past tense) once finished.
 */
export interface AgentStep {
  id: string;
  tool: string;
  runningTitle: string;
  doneTitle: string;
  description?: string;
  status: AgentStepStatus;
  startedAt: string;
  completedAt?: string;
}

export type CasePhaseStatus = "open" | "done";

/**
 * One stage of the case — "Investigating the leak", "Arranging a plumber" —
 * with the tool calls the agent made while it was the current stage.
 *
 * The agent names stages as it works; "Closed" and "Reopened" are added by
 * the system, which is what `kind` marks.
 */
export interface CasePhase {
  id: string;
  title: string;
  status: CasePhaseStatus;
  kind?: "closed" | "reopened";
  startedAt: string;
  completedAt?: string;
  steps: AgentStep[];
}

/**
 * Who answers the guest.
 *
 *   auto    the agent replies on its own; gated actions still need approval
 *   manual  the agent stays quiet and a human writes every message
 */
export type ConversationMode = "auto" | "manual";

/**
 * The agent's view that a case is finished, held for the operator to answer.
 *
 * Only ever set in manual mode. On auto the agent closes a case itself; once
 * a person is answering the guest, ending their case is their call, so the
 * agent's `close_case` stops here and the dashboard asks.
 */
/**
 * The agent stepping back, and why.
 *
 * Unlike a close suggestion this is not a question — by the time it reaches
 * the dashboard the conversation is already manual, because the agent told
 * the guest a colleague was taking over and that has to be true before
 * anyone reads it. The card reports; it does not ask permission.
 */
export interface Handover {
  reason: string;
  urgency: "urgent" | "high" | "medium" | "low";
  /** How the agent thinks the guest should be reached. */
  channel?: "phone" | "email";
  /** ISO 8601. */
  at: string;
  /** Set once an operator has said they have it. */
  acknowledgedAt?: string;
}

export interface CloseSuggestion {
  /** What the guest confirmed, in the agent's words. Shown on the card. */
  reason: string;
  /** ISO 8601. */
  at: string;
}

/**
 * A playbook the agent would like to follow from now on, drafted from a case
 * that had no written process. Nothing uses it until an operator approves it.
 */
export interface PlaybookSuggestion {
  id: string;
  targetId: string;
  label: string;
  /** What a guest would write for this to apply. Also what the agent sees. */
  when: string;
  /** Markdown, shown as text. */
  content: string;
  /** The live text it would replace. */
  currentContent?: string;
  kind: "new" | "addition" | "update";
  rationale: string;
  /** What people said or decided in the case, quoted. */
  evidence: string[];
  /** What to look at twice before approving. */
  warnings: string[];
}

/** The context an operator needs without leaving the screen. */
export interface ConversationDetails {
  property: string;
  tenantName: string;
  checkInOut: string;
}

export interface Conversation {
  id: string;
  /**
   * The tenant's WhatsApp id. Always present: every conversation the
   * dashboard draws comes from the store, so there is always a number behind
   * it to write to, copy, or call.
   */
  waId: string;
  title: string;
  status: ConversationStatus;
  /** Drives the blue dot in the navigation. */
  unread: boolean;
  mode: ConversationMode;
  details: ConversationDetails;
  messages: Message[];
  /** Present when the agent is waiting on a human decision. */
  approval?: ApprovalRequest;
  /** Present when the agent thinks this is over and manual mode held it back. */
  closeSuggestion?: CloseSuggestion;
  /** Present when the agent handed this to a person and stopped replying. */
  handover?: Handover;
  /** Approved actions the agent is still carrying out. */
  activeActions: ActiveAction[];
  /** Tool calls the agent has made (or is making) on this case. */
  steps: AgentStep[];
  /**
   * The case's stages, each holding its own tool calls. Empty for a case the
   * agent never named a stage on — that one shows `steps` as a plain list.
   */
  phases: CasePhase[];
}

/** Section headings in the left-hand navigation, in display order. */
export const CONVERSATION_SECTIONS: {
  status: ConversationStatus;
  label: string;
}[] = [
  { status: "needs_attention", label: "Need Attention" },
  { status: "ongoing", label: "Ongoing" },
  { status: "closed", label: "Closed" },
];
