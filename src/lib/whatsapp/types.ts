/**
 * Vonage Messages API wire types, WhatsApp channel only.
 *
 * These are the *wire* format, not our domain model — `normalize.ts` converts
 * between the two. From the Messages API OpenAPI reference, version 1.22.0.
 */

/* -------------------------------------------------------------------------- */
/* Inbound: webhook requests, one message or one status each                  */
/* -------------------------------------------------------------------------- */

/** A file a tenant sent. Vonage says where it is, but not what it is. */
export interface WebhookMedia {
  url: string;
  name?: string;
  caption?: string;
}

/** A tenant's message. */
export interface WebhookMessage {
  channel: string;
  /** The idempotency key. */
  message_uuid: string;
  /** Our number, without a leading plus. */
  to: string;
  /** The tenant's number, or a business-scoped id if they hide it. */
  from: string;
  timestamp: string;
  message_type: string;
  profile?: { name?: string };
  whatsapp?: { sender?: { wa_id?: string; user_id?: string } };
  text?: string;
  image?: WebhookMedia;
  audio?: WebhookMedia;
  file?: WebhookMedia;
  location?: { lat: number; long: number; name?: string; address?: string };
  /** `emoji` is absent when the tenant takes a reaction back. */
  reaction?: { action?: "react" | "unreact"; emoji?: string };
}

/** What became of a message we sent. */
export interface WebhookStatus {
  channel: string;
  message_uuid: string;
  to: string;
  from: string;
  timestamp: string;
  status: "submitted" | "delivered" | "read" | "rejected" | "undeliverable";
  error?: ProviderError;
}

export interface ProviderError {
  type?: string;
  title?: string;
  detail?: string;
}

/* -------------------------------------------------------------------------- */
/* Outbound: send requests and responses                                      */
/* -------------------------------------------------------------------------- */

/**
 * Largest file we download, and what the chat-images bucket accepts. WhatsApp
 * caps photos at 5 MB; the rest is room for an original sent as a file.
 */
export const MEDIA_MAX_BYTES = 20 * 1024 * 1024;

/**
 * Largest voice message we transcribe. Far above any spoken message (Ogg/Opus
 * is about 2 KB per second), and a bound on what one message can cost us.
 */
export const VOICE_MAX_BYTES = 4 * 1024 * 1024;

/** Body text is capped at 4096 characters by WhatsApp. */
export const TEXT_BODY_MAX_LENGTH = 4096;

export interface SendRequest {
  channel: "whatsapp";
  message_type: "text";
  to: string;
  from: string;
  text: string;
}

export interface SendResponse {
  message_uuid?: string;
}
