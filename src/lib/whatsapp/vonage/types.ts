/**
 * Vonage Messages API wire types, WhatsApp channel only.
 *
 * Like `../types.ts` these mirror the provider and are not our domain model;
 * `normalize.ts` next to this file converts. From the Messages API OpenAPI
 * reference, version 1.22.0.
 */

/** Media lives at a url, unlike Meta's, where the webhook carries an id. */
export interface VonageMedia {
  url: string;
  name?: string;
  caption?: string;
}

/** Inbound: a tenant's message. */
export interface VonageInbound {
  channel: string;
  /** The idempotency key, like Meta's "wamid.…". */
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
  image?: VonageMedia;
  audio?: VonageMedia;
  file?: VonageMedia;
  location?: { lat: number; long: number; name?: string; address?: string };
  reaction?: { action?: "react" | "unreact"; emoji?: string };
}

/** What became of a message we sent. */
export interface VonageStatus {
  channel: string;
  message_uuid: string;
  status: "submitted" | "delivered" | "read" | "rejected" | "undeliverable";
  error?: VonageError;
}

export interface VonageError {
  type?: string;
  title?: string;
  detail?: string;
}

export interface VonageSendRequest {
  channel: "whatsapp";
  message_type: "text";
  to: string;
  from: string;
  text: string;
}

export interface VonageSendResponse {
  message_uuid?: string;
}
