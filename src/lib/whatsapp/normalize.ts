/**
 * Wire format to domain model.
 *
 * A single webhook POST can carry several entries, each with several changes,
 * each with several messages or statuses. This flattens all of that into two
 * plain lists the rest of the app can loop over.
 *
 * Nothing here touches the store or the agent — it is a pure transformation,
 * which is what makes it the one place to look when a payload confuses us.
 */

import type { InboundInput } from "@/lib/conversations/store";
import type {
  DeliveryStatus,
  Message,
  MessageKind,
  MessageMedia,
} from "@/lib/conversations/types";

import type {
  WebhookMedia,
  WebhookMessage,
  WebhookPayload,
  WebhookStatus,
  WebhookValue,
} from "./types";
import type { VonageInbound } from "./vonage/types";

export interface NormalizedStatus {
  providerMessageId: string;
  status: DeliveryStatus;
  error?: string;
}

export interface NormalizedPayload {
  inbound: InboundInput[];
  statuses: NormalizedStatus[];
  /** Changes for a number that is not ours, by phone number id. */
  foreignNumbers: string[];
}

/** Meta sends Unix seconds as a string. */
function toIso(timestamp: string): string {
  const seconds = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(seconds)) return new Date().toISOString();
  return new Date(seconds * 1000).toISOString();
}

function toMedia(media: WebhookMedia & { filename?: string }): MessageMedia {
  return {
    providerId: media.id,
    mimeType: media.mime_type,
    caption: media.caption,
    filename: media.filename,
  };
}

/**
 * Describes a message we cannot render as text.
 *
 * The agent needs *something* to reason about, and an operator reading the
 * transcript needs to know a voice note arrived rather than seeing a gap. The
 * full payload is kept on the message's `raw` field either way.
 */
function describeUnsupported(message: WebhookMessage): string {
  switch (message.type) {
    case "audio":
      return "[voice message]";
    case "video":
      return "[video]";
    case "sticker":
      return "[sticker]";
    case "contacts":
      return "[shared a contact]";
    case "order":
      return "[order]";
    case "reaction":
      return message.reaction?.emoji
        ? `[reacted ${message.reaction.emoji}]`
        : "[removed a reaction]";
    case "button":
    case "interactive":
      return "[tapped a button]";
    case "system":
      return "[system message]";
    default:
      return `[unsupported message: ${message.type}]`;
  }
}

interface Classified {
  kind: MessageKind;
  text?: string;
  media?: MessageMedia;
  location?: InboundInput["location"];
}

function classify(message: WebhookMessage): Classified {
  switch (message.type) {
    case "text":
      return { kind: "text", text: message.text?.body ?? "" };

    case "image":
      return message.image
        ? { kind: "media", media: toMedia(message.image), text: message.image.caption }
        : { kind: "unsupported", text: describeUnsupported(message) };

    case "document":
      return message.document
        ? {
            kind: "media",
            media: toMedia(message.document),
            text: message.document.caption,
          }
        : { kind: "unsupported", text: describeUnsupported(message) };

    case "audio":
      return message.audio
        ? {
            kind: "media",
            // Recorded as pending, so a message that arrives meanwhile can see
            // that there is something still to read (speech/transcribe.ts).
            media: { ...toMedia(message.audio), transcription: { state: "pending" } },
          }
        : { kind: "unsupported", text: describeUnsupported(message) };

    case "location":
      return message.location
        ? { kind: "location", location: message.location }
        : { kind: "unsupported", text: describeUnsupported(message) };

    default:
      return { kind: "unsupported", text: describeUnsupported(message) };
  }
}

function normalizeMessage(
  message: WebhookMessage,
  value: WebhookValue,
): InboundInput | null {
  // Identify the tenant. `from` is the phone number; for users identified by a
  // username Meta omits it and only a business-scoped id is available. Without
  // either we cannot attribute the message, so drop it rather than guess.
  const contact = value.contacts?.[0];
  const waId = message.from ?? contact?.wa_id ?? message.from_user_id;
  if (!waId) return null;

  const { kind, text, media, location } = classify(message);

  return {
    waId,
    profileName: contact?.profile?.name,
    providerMessageId: message.id,
    kind,
    text,
    media,
    location,
    createdAt: toIso(message.timestamp),
    raw: message,
  };
}

function normalizeStatus(status: WebhookStatus): NormalizedStatus {
  const error = status.errors?.[0];
  return {
    providerMessageId: status.id,
    status: status.status,
    error: error ? `${error.code} ${error.title}` : undefined,
  };
}

/**
 * Flattens a webhook payload.
 *
 * Unknown `field` values are skipped: a WhatsApp Business Account emits
 * notifications we have not subscribed to or do not care about, and they must
 * not fail the request — Meta would retry a payload we will never want.
 *
 * So are changes for another phone number. One app receives the webhooks of
 * every number it is subscribed to, and replies always leave from ours: a
 * message to a different number would be answered from the wrong one. The
 * dashboard's "Test" button sends such a payload too.
 */
export function normalizePayload(
  payload: WebhookPayload,
  phoneNumberId: string,
): NormalizedPayload {
  const inbound: InboundInput[] = [];
  const statuses: NormalizedStatus[] = [];
  const foreignNumbers: string[] = [];

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const value = change.value;
      if (!value) continue;

      const addressee = value.metadata?.phone_number_id;
      if (addressee !== phoneNumberId) {
        foreignNumbers.push(addressee ?? "unknown");
        continue;
      }

      for (const message of value.messages ?? []) {
        const normalized = normalizeMessage(message, value);
        if (normalized) inbound.push(normalized);
      }
      for (const status of value.statuses ?? []) {
        statuses.push(normalizeStatus(status));
      }
    }
  }

  return { inbound, statuses, foreignNumbers };
}

/**
 * Whether a recorded message is an emoji reaction.
 *
 * Reactions stay in the transcript but are not something to answer: a thumbs-up
 * on our reply must not start another agent turn.
 */
export function isReaction(message: Pick<Message, "raw">): boolean {
  // Meta's payload and Vonage's name the type differently.
  const raw = message.raw as Partial<WebhookMessage & VonageInbound> | undefined;
  return raw?.type === "reaction" || raw?.message_type === "reaction";
}

/**
 * A shallow structural check before trusting a parsed body.
 *
 * The signature already proves the payload came from Meta, so this guards
 * against shape drift rather than against an attacker.
 */
export function isWebhookPayload(value: unknown): value is WebhookPayload {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<WebhookPayload>;
  return candidate.object === "whatsapp_business_account" && Array.isArray(candidate.entry);
}
