/**
 * In-memory conversation store, used when DATABASE_URL is unset.
 *
 * A development stand-in with the same behaviour as the Postgres store:
 *
 *   - State is lost on restart, and is not shared between serverless instances.
 *     Fine for one `next dev` process; wrong for anything deployed.
 *   - The idempotency set grows without bound. Postgres uses a unique index on
 *     the provider message id instead.
 */

import { randomUUID } from "node:crypto";

import type { ConversationStore, InboundInput, InboundResult, OutboundInput } from "./store-types";
import { STATUS_RANK } from "./store-types";
import type { Conversation, DeliveryStatus, Message } from "./types";

interface StoreState {
  /** By conversation id. */
  conversations: Map<string, Conversation>;
  /** The tenant's current conversation id, by wa_id. */
  currentByWaId: Map<string, string>;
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
    currentByWaId: new Map(),
    seenProviderIds: new Set(),
    byProviderId: new Map(),
  };
  return scope[GLOBAL_KEY];
}

/** The tenant's conversation, creating it — and its id — on first contact. */
function currentConversation(waId: string, profileName?: string): Conversation {
  const store = state();
  const existingId = store.currentByWaId.get(waId);
  const existing = existingId ? store.conversations.get(existingId) : undefined;
  if (existing) {
    // A tenant can change their WhatsApp profile name between messages.
    if (profileName && profileName !== existing.profileName) {
      existing.profileName = profileName;
    }
    return existing;
  }

  const now = new Date().toISOString();
  const created: Conversation = {
    id: randomUUID(),
    waId,
    profileName,
    messages: [],
    createdAt: now,
    lastMessageAt: now,
  };
  store.conversations.set(created.id, created);
  store.currentByWaId.set(waId, created.id);
  return created;
}

function findMessage(messageId: string): Message | undefined {
  for (const conversation of state().conversations.values()) {
    const found = conversation.messages.find((m) => m.id === messageId);
    if (found) return found;
  }
  return undefined;
}

export const memoryStore: ConversationStore = {
  kind: "memory",

  async listConversations() {
    return [...state().conversations.values()].sort((a, b) =>
      b.lastMessageAt.localeCompare(a.lastMessageAt),
    );
  },

  async getConversation(id) {
    return state().conversations.get(id);
  },

  async getConversationByWaId(waId) {
    const id = state().currentByWaId.get(waId);
    return id ? state().conversations.get(id) : undefined;
  },

  async recordInbound(input: InboundInput): Promise<InboundResult> {
    const store = state();

    if (store.seenProviderIds.has(input.providerMessageId)) {
      return { status: "duplicate", providerMessageId: input.providerMessageId };
    }
    store.seenProviderIds.add(input.providerMessageId);

    const conversation = currentConversation(input.waId, input.profileName);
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
  },

  async recordOutbound(input: OutboundInput): Promise<Message> {
    const conversation = currentConversation(input.waId);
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
  },

  async markSent(messageId, providerMessageId) {
    const message = findMessage(messageId);
    if (!message) return;
    message.providerMessageId = providerMessageId;
    if (message.status === "pending") message.status = "sent";
    state().byProviderId.set(providerMessageId, messageId);
  },

  async markFailed(messageId, error) {
    const message = findMessage(messageId);
    if (!message) return;
    message.status = "failed";
    message.error = error;
  },

  async applyDeliveryStatus(providerMessageId: string, status: DeliveryStatus, error?: string) {
    const messageId = state().byProviderId.get(providerMessageId);
    if (!messageId) return;
    const message = findMessage(messageId);
    if (!message) return;

    if (STATUS_RANK[status] > STATUS_RANK[message.status]) {
      message.status = status;
      if (error) message.error = error;
    }
  },

  async setTranscription(messageId, transcription, text) {
    const message = findMessage(messageId);
    if (!message?.media) return;
    message.media = { ...message.media, transcription };
    if (text !== undefined) message.text = text;
  },

  async setStoredFile(messageId, stored) {
    const message = findMessage(messageId);
    if (!message?.media) return;
    message.media = { ...message.media, stored };
  },

  async deleteConversation(id) {
    const store = state();
    const conversation = store.conversations.get(id);
    if (!conversation) return false;

    store.conversations.delete(id);

    for (const message of conversation.messages) {
      if (message.providerMessageId) {
        store.byProviderId.delete(message.providerMessageId);
        store.seenProviderIds.delete(message.providerMessageId);
      }
    }

    if (store.currentByWaId.get(conversation.waId) === id) {
      let replacement: Conversation | undefined;
      for (const candidate of store.conversations.values()) {
        if (candidate.waId !== conversation.waId) continue;
        if (
          !replacement ||
          candidate.lastMessageAt.localeCompare(replacement.lastMessageAt) > 0
        ) {
          replacement = candidate;
        }
      }
      if (replacement) {
        store.currentByWaId.set(conversation.waId, replacement.id);
      } else {
        store.currentByWaId.delete(conversation.waId);
      }
    }

    return true;
  },

  async reset() {
    const scope = globalThis as GlobalWithStore;
    delete scope[GLOBAL_KEY];
  },
};
