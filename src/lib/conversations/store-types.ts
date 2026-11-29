/**
 * The contract both conversation stores implement (memory and Postgres).
 * Callers use the functions in store.ts, never an implementation directly.
 */

import type {
  Conversation,
  DeliveryStatus,
  Message,
  MessageAuthor,
  MessageKind,
  MessageMedia,
  StoredFile,
  Transcription,
} from "./types";

export interface InboundInput {
  waId: string;
  profileName?: string;
  providerMessageId: string;
  kind: MessageKind;
  text?: string;
  media?: MessageMedia;
  location?: Message["location"];
  /** ISO 8601, from the provider's own timestamp. */
  createdAt: string;
  raw?: unknown;
}

export type InboundResult =
  | { status: "recorded"; message: Message; conversation: Conversation }
  | { status: "duplicate"; providerMessageId: string };

export interface OutboundInput {
  waId: string;
  author: MessageAuthor;
  text: string;
}

export interface ConversationStore {
  readonly kind: "memory" | "postgres";

  /** Most recently active first. */
  listConversations(): Promise<Conversation[]>;
  getConversation(id: string): Promise<Conversation | undefined>;
  /** The tenant's current conversation: the one their next message joins. */
  getConversationByWaId(waId: string): Promise<Conversation | undefined>;

  recordInbound(input: InboundInput): Promise<InboundResult>;
  recordOutbound(input: OutboundInput): Promise<Message>;
  markSent(messageId: string, providerMessageId: string): Promise<void>;
  markFailed(messageId: string, error: string): Promise<void>;
  applyDeliveryStatus(
    providerMessageId: string,
    status: DeliveryStatus,
    error?: string,
  ): Promise<void>;

  /** Stores how transcribing a voice message went, and its text if it worked. */
  setTranscription(messageId: string, transcription: Transcription, text?: string): Promise<void>;

  /** Stores where the photo of a message was saved, or why it was not. */
  setStoredFile(messageId: string, stored: StoredFile): Promise<void>;

  /** Removes a conversation and all of its messages. Returns false if not found. */
  deleteConversation(id: string): Promise<boolean>;

  /** Drops every message. Refused for any database but the local stack. */
  reset(): Promise<void>;
}

/** Delivery status is monotonic; a late `sent` must not undo a `read`. */
export const STATUS_RANK: Record<DeliveryStatus, number> = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

/** Thrown by `reset()` when it would wipe a shared database. */
export class ResetRefusedError extends Error {}
