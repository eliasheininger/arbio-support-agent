/**
 * Wire format to domain model.
 *
 * Nothing here touches the store or the agent — it is a pure transformation,
 * which is what makes it the one place to look when a payload confuses us.
 */

import type { InboundInput } from "@/lib/conversations/store";
import type { DeliveryStatus, Message, MessageMedia } from "@/lib/conversations/types";

import { mimeTypeOf } from "./mime";
import type { ProviderError, WebhookMedia, WebhookMessage, WebhookStatus } from "./types";

export interface NormalizedStatus {
  providerMessageId: string;
  status: DeliveryStatus;
  error?: string;
}

export type NormalizedPayload =
  | { kind: "message"; message: InboundInput }
  | { kind: "status"; status: NormalizedStatus }
  /** A message to a number that is not ours. */
  | { kind: "foreign"; number: string };

const STATUS: Readonly<Record<WebhookStatus["status"], DeliveryStatus>> = {
  submitted: "sent",
  delivered: "delivered",
  read: "read",
  rejected: "failed",
  undeliverable: "failed",
};

/** Numbers are stored and compared without a plus. */
function bare(number: string): string {
  return number.replace(/^\+/, "");
}

/** ISO 8601, sometimes with a space for the "T". UTC when it names no zone. */
function toIso(timestamp: string): string {
  const iso = timestamp.trim().replace(" ", "T");
  const date = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

/**
 * `fallback` is for a file without a telling name: WhatsApp records voice
 * messages as Ogg/Opus and delivers photos as JPEG.
 */
function toMedia(media: WebhookMedia, fallback?: string): MessageMedia {
  return {
    providerId: media.url,
    mimeType: mimeTypeOf(media.name ?? media.url) ?? fallback,
    caption: media.caption,
  };
}

/**
 * Describes a message we cannot render as text.
 *
 * The agent needs *something* to reason about, and an operator reading the
 * transcript needs to know a video arrived rather than seeing a gap. The full
 * payload is kept on the message's `raw` field either way.
 */
function describeUnsupported(message: WebhookMessage): string {
  switch (message.message_type) {
    case "audio":
      return "[voice message]";
    case "video":
      return "[video]";
    case "sticker":
      return "[sticker]";
    case "contact":
      return "[shared a contact]";
    case "order":
      return "[order]";
    case "reaction":
      return message.reaction?.emoji
        ? `[reacted ${message.reaction.emoji}]`
        : "[removed a reaction]";
    case "button":
    case "reply":
      return "[tapped a button]";
    default:
      return `[unsupported message: ${message.message_type}]`;
  }
}

function classify(
  message: WebhookMessage,
): Pick<InboundInput, "kind" | "text" | "media" | "location"> {
  switch (message.message_type) {
    case "text":
      return { kind: "text", text: message.text ?? "" };

    case "image":
      if (!message.image?.url) break;
      return {
        kind: "media",
        media: toMedia(message.image, "image/jpeg"),
        text: message.image.caption,
      };

    case "file":
      if (!message.file?.url) break;
      return {
        kind: "media",
        media: { ...toMedia(message.file), filename: message.file.name },
        text: message.file.caption,
      };

    case "audio":
      if (!message.audio?.url) break;
      return {
        kind: "media",
        // Recorded as pending, so a message that arrives meanwhile can see
        // that there is something still to read (speech/transcribe.ts).
        media: { ...toMedia(message.audio, "audio/ogg"), transcription: { state: "pending" } },
      };

    case "location": {
      if (!message.location) break;
      const { lat, long, name, address } = message.location;
      return { kind: "location", location: { latitude: lat, longitude: long, name, address } };
    }
  }
  return { kind: "unsupported", text: describeUnsupported(message) };
}

export function describeError(error: ProviderError | undefined): string | undefined {
  return [error?.title, error?.detail].filter(Boolean).join(": ") || undefined;
}

function isStatus(value: WebhookMessage | WebhookStatus): value is WebhookStatus {
  return "status" in value && Object.hasOwn(STATUS, value.status);
}

/**
 * Null when the payload is not a WhatsApp message or status we understand. That
 * must not fail the request, or Vonage retries it for a day.
 *
 * Replies always leave from `number`, so a message to another one is not ours:
 * it would be answered from the wrong number.
 */
export function normalizePayload(value: unknown, number: string): NormalizedPayload | null {
  if (typeof value !== "object" || value === null) return null;
  const payload = value as WebhookMessage | WebhookStatus;
  if (payload.channel !== "whatsapp" || typeof payload.message_uuid !== "string") return null;

  if (isStatus(payload)) {
    return {
      kind: "status",
      status: {
        providerMessageId: payload.message_uuid,
        status: STATUS[payload.status],
        error: describeError(payload.error),
      },
    };
  }

  if (typeof payload.message_type !== "string" || typeof payload.to !== "string") return null;
  // Absent for a tenant who hides their number; then `from` is their id.
  const sender = payload.whatsapp?.sender?.wa_id ?? payload.from;
  if (typeof sender !== "string") return null;

  if (bare(payload.to) !== bare(number)) return { kind: "foreign", number: payload.to };

  return {
    kind: "message",
    message: {
      waId: bare(sender),
      profileName: payload.profile?.name,
      providerMessageId: payload.message_uuid,
      ...classify(payload),
      createdAt: toIso(payload.timestamp ?? ""),
      raw: payload,
    },
  };
}

/**
 * Whether a recorded message is an emoji reaction.
 *
 * Reactions stay in the transcript but are not something to answer: a thumbs-up
 * on our reply must not start another agent turn.
 */
export function isReaction(message: Pick<Message, "raw">): boolean {
  // `type` is how Meta's payloads name it, in messages from before Vonage.
  const raw = message.raw as { message_type?: string; type?: string } | undefined;
  return raw?.message_type === "reaction" || raw?.type === "reaction";
}
