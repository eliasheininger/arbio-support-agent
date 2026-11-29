/**
 * Vonage's wire format to the domain model, as `../normalize.ts` does for Meta.
 *
 * Vonage puts one message or one status in a request, where Meta nests lists.
 */

import type { InboundInput } from "@/lib/conversations/store";
import type { DeliveryStatus, MessageMedia } from "@/lib/conversations/types";

import type { NormalizedPayload, NormalizedStatus } from "../normalize";
import type { VonageError, VonageInbound, VonageMedia, VonageStatus } from "./types";

const STATUS: Record<VonageStatus["status"], DeliveryStatus> = {
  submitted: "sent",
  delivered: "delivered",
  read: "read",
  rejected: "failed",
  undeliverable: "failed",
};

/** Numbers are compared and stored without a plus, as Meta's wa_id is. */
function digits(number: string): string {
  return number.replace(/^\+/, "");
}

/** ISO 8601, sometimes with a space for the "T". Always UTC when it names no zone. */
function toIso(timestamp: string): string {
  const iso = timestamp.trim().replace(" ", "T");
  const date = new Date(/(Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

const MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/opus",
  wav: "audio/wav",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  amr: "audio/amr",
  pdf: "application/pdf",
};

/**
 * Vonage does not say what a file is, so its name has to. A voice message or a
 * photo may have none: WhatsApp records Ogg/Opus and delivers photos as JPEG,
 * which is what `fallback` is for.
 */
function toMedia(media: VonageMedia, fallback?: string): MessageMedia {
  const path = media.name ?? media.url.split(/[?#]/)[0];
  const extension = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  return {
    providerId: media.url,
    mimeType: (extension && MIME_TYPES[extension]) ?? fallback,
    caption: media.caption,
    filename: media.name,
  };
}

function describeUnsupported(message: VonageInbound): string {
  switch (message.message_type) {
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

function classify(message: VonageInbound): Pick<InboundInput, "kind" | "text" | "media" | "location"> {
  if (message.message_type === "text") {
    return { kind: "text", text: message.text ?? "" };
  }
  if (message.message_type === "image" && message.image?.url) {
    const media = toMedia(message.image, "image/jpeg");
    return { kind: "media", media, text: media.caption };
  }
  if (message.message_type === "file" && message.file?.url) {
    const media = toMedia(message.file);
    return { kind: "media", media, text: media.caption };
  }
  if (message.message_type === "audio" && message.audio?.url) {
    // Pending until speech/transcribe.ts has read it, as for Meta's.
    const media = toMedia(message.audio, "audio/ogg");
    return { kind: "media", media: { ...media, transcription: { state: "pending" } } };
  }
  if (message.message_type === "location" && message.location) {
    const { lat, long, name, address } = message.location;
    return { kind: "location", location: { latitude: lat, longitude: long, name, address } };
  }
  return { kind: "unsupported", text: describeUnsupported(message) };
}

export function describeError(error: VonageError | undefined): string | undefined {
  return [error?.title, error?.detail].filter(Boolean).join(": ") || undefined;
}

function isStatus(value: VonageInbound | VonageStatus): value is VonageStatus {
  return "status" in value && Object.hasOwn(STATUS, value.status);
}

/** Null when the payload is not a WhatsApp message or status we understand. */
export function normalizeVonagePayload(value: unknown, number: string): NormalizedPayload | null {
  if (typeof value !== "object" || value === null) return null;
  const payload = value as VonageInbound | VonageStatus;
  if (payload.channel !== "whatsapp" || typeof payload.message_uuid !== "string") return null;

  if (isStatus(payload)) {
    const status: NormalizedStatus = {
      providerMessageId: payload.message_uuid,
      status: STATUS[payload.status],
      error: describeError(payload.error),
    };
    return { inbound: [], statuses: [status], foreignNumbers: [] };
  }

  if (typeof payload.message_type !== "string") return null;
  const sender = payload.whatsapp?.sender?.wa_id ?? payload.from;
  if (typeof sender !== "string" || typeof payload.to !== "string") return null;

  // Replies leave from our number, so a message to another one is not ours.
  if (digits(payload.to) !== digits(number)) {
    return { inbound: [], statuses: [], foreignNumbers: [payload.to] };
  }

  const inbound: InboundInput = {
    waId: digits(sender),
    profileName: payload.profile?.name,
    providerMessageId: payload.message_uuid,
    ...classify(payload),
    createdAt: toIso(payload.timestamp ?? ""),
    raw: payload,
  };
  return { inbound: [inbound], statuses: [], foreignNumbers: [] };
}
