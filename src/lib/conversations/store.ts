/**
 * Conversation store.
 *
 * Every caller goes through these functions rather than touching the data, so
 * the backing store can change without the gateway, agent, or dashboard
 * noticing. Two implementations, chosen by the environment:
 *
 *   DATABASE_URL set    Postgres (Supabase): one `complaints` row per message,
 *                       grouped by a conversation_id UUID. See store-postgres.ts.
 *   DATABASE_URL unset  memory, lost on restart. See store-memory.ts.
 */

import { databaseUrl } from "@/lib/db/client";

import { memoryStore } from "./store-memory";
import { postgresStore } from "./store-postgres";
import type { ConversationStore, InboundInput, OutboundInput } from "./store-types";
import type { DeliveryStatus, StoredFile, Transcription } from "./types";

export type { InboundInput, InboundResult, OutboundInput } from "./store-types";
export { ResetRefusedError } from "./store-types";

function store(): ConversationStore {
  return databaseUrl() ? postgresStore : memoryStore;
}

export function storeKind(): ConversationStore["kind"] {
  return store().kind;
}

/* Reads ------------------------------------------------------------------- */

/** Most recently active first. */
export function listConversations() {
  return store().listConversations();
}

export function getConversation(id: string) {
  return store().getConversation(id);
}

/** The tenant's current conversation: the one their next message joins. */
export function getConversationByWaId(waId: string) {
  return store().getConversationByWaId(waId);
}

/* Writes ------------------------------------------------------------------ */

/**
 * Records an inbound message, ignoring replays.
 *
 * Meta retries aggressively when a webhook is slow or errors, and the same
 * message id arrives again. Recording it twice would make the agent answer
 * twice, so the provider id is the idempotency key.
 */
export function recordInbound(input: InboundInput) {
  return store().recordInbound(input);
}

/**
 * Records an outbound message before it is sent, in `pending`.
 *
 * Persisting first means a send that fails still leaves a trace an operator can
 * see, rather than vanishing.
 */
export function recordOutbound(input: OutboundInput) {
  return store().recordOutbound(input);
}

/** Attaches the provider's id once a send is accepted, and marks it sent. */
export function markSent(messageId: string, providerMessageId: string) {
  return store().markSent(messageId, providerMessageId);
}

export function markFailed(messageId: string, error: string) {
  return store().markFailed(messageId, error);
}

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
) {
  return store().applyDeliveryStatus(providerMessageId, status, error);
}

/** Stores how transcribing a voice message went, and its text if it worked. */
export function setTranscription(messageId: string, transcription: Transcription, text?: string) {
  return store().setTranscription(messageId, transcription, text);
}

/** Stores where the photo of a message was saved, or why it was not. */
export function setStoredFile(messageId: string, stored: StoredFile) {
  return store().setStoredFile(messageId, stored);
}

/** Removes a conversation and all of its messages. Returns false if not found. */
export function deleteConversation(id: string) {
  return store().deleteConversation(id);
}

/**
 * Drops every message. For the simulator's reset button and for tests; refused
 * (ResetRefusedError) when the database is anything but the local stack.
 */
export function reset() {
  return store().reset();
}
