/**
 * The nouns of the support dashboard.
 *
 * These types are the contract the UI binds to. The WhatsApp gateway and the
 * agent runtime will produce the same shapes, so swapping the mock data in
 * `src/lib/mock` for a real store should not touch the components.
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
}

export interface TextMessage extends MessageBase {
  kind: "text";
  body: string;
}

export interface ImageMessage extends MessageBase {
  kind: "image";
  url: string;
  alt: string;
  width: number;
  height: number;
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
  /** Operator-facing headline, e.g. `Agent wants to contact "Plumber"`. */
  title: string;
  /** The agent's reasoning, in plain language. */
  rationale: string;
  vendor: {
    name: string;
    distanceKm: number;
    avatarUrl?: string;
  };
  facts: ApprovalFact[];
  status: "pending" | "approved" | "declined";
}

/** One step in the ticket's resolution checklist. */
export interface ResolutionStep {
  id: string;
  label: string;
  done: boolean;
}

/**
 * Who answers the guest.
 *
 *   auto    the agent replies on its own; gated actions still need approval
 *   manual  the agent stays quiet and a human writes every message
 */
export type ConversationMode = "auto" | "manual";

/** The context an operator needs without leaving the screen. */
export interface ConversationDetails {
  property: string;
  tenantName: string;
  checkInOut: string;
}

export interface Conversation {
  id: string;
  title: string;
  status: ConversationStatus;
  /** Drives the blue dot in the navigation. */
  unread: boolean;
  mode: ConversationMode;
  details: ConversationDetails;
  messages: Message[];
  /** Present when the agent is waiting on a human decision. */
  approval?: ApprovalRequest;
  resolution: ResolutionStep[];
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
