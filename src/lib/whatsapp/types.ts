/**
 * WhatsApp Cloud API wire types.
 *
 * These mirror Meta's payloads field for field. They are the *wire* format,
 * not our domain model — `normalize.ts` converts between the two. Keeping them
 * separate means a Graph API change touches one file.
 *
 * Shapes verified against Meta's messages webhook reference and the text
 * message send reference (Graph API v27.0).
 */

/* -------------------------------------------------------------------------- */
/* Inbound: webhook notifications                                             */
/* -------------------------------------------------------------------------- */

export interface WebhookPayload {
  object: "whatsapp_business_account";
  entry: WebhookEntry[];
}

export interface WebhookEntry {
  /** WhatsApp Business Account id. */
  id: string;
  changes: WebhookChange[];
}

export interface WebhookChange {
  value: WebhookValue;
  field: "messages" | string;
}

export interface WebhookValue {
  messaging_product: "whatsapp";
  metadata: {
    display_phone_number: string;
    phone_number_id: string;
  };
  contacts?: WebhookContact[];
  /** Present on inbound messages. */
  messages?: WebhookMessage[];
  /** Present on delivery receipts. Never alongside `messages`. */
  statuses?: WebhookStatus[];
}

export interface WebhookContact {
  profile?: { name?: string };
  /** Absent for users identified by username, like `WebhookMessage.from`. */
  wa_id?: string;
  /** Business-scoped user id. Present for users identified by username. */
  user_id?: string;
}

/** Message types we handle explicitly; anything else falls through as unsupported. */
export type WebhookMessageType =
  | "text"
  | "image"
  | "audio"
  | "document"
  | "video"
  | "sticker"
  | "location"
  | "contacts"
  | "button"
  | "interactive"
  | "order"
  | "reaction"
  | "system"
  | "unknown";

export interface WebhookMessage {
  /** Tenant's phone number. May be absent for username-identified users. */
  from?: string;
  from_user_id?: string;
  /** Provider message id, "wamid.…". The idempotency key. */
  id: string;
  /** Unix seconds, as a string. */
  timestamp: string;
  type: WebhookMessageType;
  text?: { body: string };
  image?: WebhookMedia;
  /** `voice` is true for a recording, false for a forwarded audio file. */
  audio?: WebhookMedia & { voice?: boolean };
  video?: WebhookMedia;
  document?: WebhookMedia & { filename?: string };
  sticker?: WebhookMedia;
  location?: {
    latitude: number;
    longitude: number;
    name?: string;
    address?: string;
  };
  /** `emoji` is absent when the tenant takes a reaction back. */
  reaction?: { message_id: string; emoji?: string };
  /** Set when the tenant replies to a specific message. */
  context?: { from?: string; id?: string };
  errors?: WebhookError[];
}

export interface WebhookMedia {
  id: string;
  mime_type?: string;
  sha256?: string;
  caption?: string;
}

export interface WebhookStatus {
  /** The wamid of the message we sent. */
  id: string;
  status: "sent" | "delivered" | "read" | "failed";
  timestamp: string;
  recipient_id: string;
  recipient_user_id?: string;
  conversation?: {
    id: string;
    origin?: { type: string };
    expiration_timestamp?: string;
  };
  pricing?: {
    billable?: boolean;
    pricing_model?: string;
    category?: string;
  };
  errors?: WebhookError[];
}

export interface WebhookError {
  code: number;
  title: string;
  message?: string;
  error_data?: { details?: string };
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

/** Body text is capped at 4096 characters by Meta. */
export const TEXT_BODY_MAX_LENGTH = 4096;

export interface SendTextRequest {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  /** Recipient's phone number in international format. */
  to?: string;
  /** Business-scoped user id, in place of `to` when the number is hidden. */
  recipient?: string;
  type: "text";
  text: {
    body: string;
    preview_url?: boolean;
  };
}

export interface SendResponse {
  messaging_product: "whatsapp";
  contacts: Array<{ input: string; wa_id: string }>;
  messages: Array<{ id: string; message_status?: string }>;
}

/** `GET /<media-id>`. The url works for five minutes. */
export interface MediaResponse {
  url?: string;
  mime_type?: string;
  file_size?: number;
}

export interface SendErrorResponse {
  error: {
    message: string;
    type?: string;
    code: number;
    error_subcode?: number;
    error_data?: { details?: string };
    fbtrace_id?: string;
  };
}
