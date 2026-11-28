/**
 * Conversation store.
 *
 * In-memory and process-local: it is a development stand-in, not the database.
 * The real store is still an open decision (docs/decisions/), so every caller
 * goes through this module's functions rather than touching the data, and
 * swapping in Postgres means reimplementing this file alone.
 *
 * Two consequences worth knowing while developing:
 *
 *   - State is lost on restart, and is not shared between serverless instances.
 *     Fine for one `next dev` process; wrong for anything deployed.
 *   - The idempotency set grows without bound. A real implementation needs a
 *     unique index on the provider message id instead.
 */

import { randomUUID } from "node:crypto";

import type {
  Conversation,
  DeliveryStatus,
  Message,
  MessageAuthor,
  MessageKind,
  MessageMedia,
} from "./types";

interface StoreState {
  conversations: Map<string, Conversation>;
  /** Provider message ids already applied, so retries do not double-reply. */
  seenProviderIds: Set<string>;
  /** Our message id by provider id, so status webhooks can find their message. */
  byProviderId: Map<string, string>;
}

/**
 * Pinned to globalThis so the module surviving a hot reload does not wipe the
 * transcript mid-conversation, which makes the simulator useless.
 */
const GLOBAL_KEY = Symbol.for("arbio.conversations.store");

type GlobalWithStore = typeof globalThis & { [GLOBAL_KEY]?: StoreState };

function state(): StoreState {
  const scope = globalThis as GlobalWithStore;
  scope[GLOBAL_KEY] ??= {
    conversations: new Map(),
    seenProviderIds: new Set(),
    byProviderId: new Map(),
  };
  return scope[GLOBAL_KEY];
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

/** Most recently active first. */
export function listConversations(): Conversation[] {
  return [...state().conversations.values()].sort((a, b) =>
    b.lastMessageAt.localeCompare(a.lastMessageAt),
  );
}

export function getConversation(id: string): Conversation | undefined {
  return state().conversations.get(id);
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

function upsertConversation(waId: string, profileName?: string): Conversation {
  const store = state();
  const existing = store.conversations.get(waId);
  if (existing) {
    // A tenant can change their WhatsApp profile name between messages.
    if (profileName && profileName !== existing.profileName) {
      existing.profileName = profileName;
    }
    return existing;
  }

  const now = new Date().toISOString();
  const created: Conversation = {
    id: waId,
    waId,
    profileName,
    messages: [],
    createdAt: now,
    lastMessageAt: now,
  };
  store.conversations.set(waId, created);
  return created;
}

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

/**
 * Records an inbound message, ignoring replays.
 *
 * Meta retries aggressively when a webhook is slow or errors, and the same
 * message id arrives again. Recording it twice would make the agent answer
 * twice, so the provider id is the idempotency key.
 */
export function recordInbound(input: InboundInput): InboundResult {
  const store = state();

  if (store.seenProviderIds.has(input.providerMessageId)) {
    return { status: "duplicate", providerMessageId: input.providerMessageId };
  }
  store.seenProviderIds.add(input.providerMessageId);

  const conversation = upsertConversation(input.waId, input.profileName);
  const message: Message = {
    id: randomUUID(),
    conversationId: conversation.id,
    direction: "inbound",
    author: "tenant",
    kind: input.kind,
    providerMessageId: input.providerMessageId,
    text: input.text,
    media: input.media,
    location: input.location,
    // Inbound messages are, by definition, delivered to us.
    status: "delivered",
    createdAt: input.createdAt,
    raw: input.raw,
  };

  conversation.messages.push(message);
  conversation.lastMessageAt = input.createdAt;
  conversation.lastInboundAt = input.createdAt;
  store.byProviderId.set(input.providerMessageId, message.id);

  return { status: "recorded", message, conversation };
}

export interface OutboundInput {
  waId: string;
  author: MessageAuthor;
  text: string;
}

/**
 * Records an outbound message before it is sent, in `pending`.
 *
 * Persisting first means a send that fails still leaves a trace an operator can
 * see, rather than vanishing.
 */
export function recordOutbound(input: OutboundInput): Message {
  const conversation = upsertConversation(input.waId);
  const message: Message = {
    id: randomUUID(),
    conversationId: conversation.id,
    direction: "outbound",
    author: input.author,
    kind: "text",
    text: input.text,
    status: "pending",
    createdAt: new Date().toISOString(),
  };

  conversation.messages.push(message);
  conversation.lastMessageAt = message.createdAt;
  return message;
}

/** Attaches the provider's id once a send is accepted, and marks it sent. */
export function markSent(messageId: string, providerMessageId: string): void {
  const store = state();
  const message = findMessage(messageId);
  if (!message) return;
  message.providerMessageId = providerMessageId;
  message.status = "sent";
  store.byProviderId.set(providerMessageId, messageId);
}

export function markFailed(messageId: string, error: string): void {
  const message = findMessage(messageId);
  if (!message) return;
  message.status = "failed";
  message.error = error;
}

/** Delivery status is monotonic; a late `sent` must not undo a `read`. */
const STATUS_RANK: Record<DeliveryStatus, number> = {
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

/**
 * Applies a status webhook.
 *
 * Meta sends up to three per outbound message (sent, delivered, read) and they
 * can arrive out of order, so a status only ever moves forward. `failed` wins
 * outright — it is the one state an operator must not miss.
 */
export function applyDeliveryStatus(
  providerMessageId: string,
  status: DeliveryStatus,
  error?: string,
): void {
  const store = state();
  const messageId = store.byProviderId.get(providerMessageId);
  if (!messageId) return;
  const message = findMessage(messageId);
  if (!message) return;

  if (STATUS_RANK[status] > STATUS_RANK[message.status]) {
    message.status = status;
    if (error) message.error = error;
  }
}

function findMessage(messageId: string): Message | undefined {
  for (const conversation of state().conversations.values()) {
    const found = conversation.messages.find((m) => m.id === messageId);
    if (found) return found;
  }
  return undefined;
}

/** Drops everything. Exposed for the simulator's reset button and for tests. */
export function reset(): void {
  const scope = globalThis as GlobalWithStore;
  delete scope[GLOBAL_KEY];
}
