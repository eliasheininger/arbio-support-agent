/**
 * Builders for Vonage payloads, used by the local simulator.
 *
 * These produce the shape Vonage sends, so the simulator drives the production
 * webhook rather than a parallel test-only path. If this file drifts from
 * Vonage's format, the webhook stops being tested — which is the point of
 * keeping the builders next to the types they build.
 */

import type { DeliveryStatus } from "@/lib/conversations/types";

import type { WhatsAppConfig } from "./config";
import { extensionOf } from "./mime";
import { simulatedMessageId } from "./simulated";
import type { WebhookMedia, WebhookMessage, WebhookStatus } from "./types";

interface Sender {
  waId: string;
  profileName?: string;
}

function envelope(config: WhatsAppConfig, { waId, profileName }: Sender, messageId?: string) {
  return {
    channel: "whatsapp",
    message_uuid: messageId ?? simulatedMessageId(),
    to: config.number,
    from: waId,
    timestamp: new Date().toISOString(),
    profile: { name: profileName },
    whatsapp: { sender: { wa_id: waId } },
  };
}

/** The type travels in the file's name, as it does in Vonage's payloads. */
function file(basename: string, url: string, mimeType: string): WebhookMedia {
  const extension = extensionOf(mimeType);
  return { url, name: extension ? `${basename}.${extension}` : basename };
}

/** An inbound text message, as if a tenant had just typed it. */
export function inboundTextPayload(
  config: WhatsAppConfig,
  params: Sender & { body: string; messageId?: string },
): WebhookMessage {
  return {
    ...envelope(config, params, params.messageId),
    message_type: "text",
    text: params.body,
  };
}

/** An inbound image, for the photo-of-the-blocked-sink case. */
export function inboundImagePayload(
  config: WhatsAppConfig,
  params: Sender & { mediaUrl: string; mimeType: string; caption?: string },
): WebhookMessage {
  return {
    ...envelope(config, params),
    message_type: "image",
    image: { ...file("image", params.mediaUrl, params.mimeType), caption: params.caption },
  };
}

/** An inbound voice message. The recording itself is fetched by its url. */
export function inboundVoicePayload(
  config: WhatsAppConfig,
  params: Sender & { mediaUrl: string; mimeType: string },
): WebhookMessage {
  return {
    ...envelope(config, params),
    message_type: "audio",
    audio: file("audio", params.mediaUrl, params.mimeType),
  };
}

/** What can become of a message once it was sent. */
export type ReportedStatus = Exclude<DeliveryStatus, "pending">;

const STATUS: Readonly<Record<ReportedStatus, WebhookStatus["status"]>> = {
  sent: "submitted",
  delivered: "delivered",
  read: "read",
  failed: "undeliverable",
};

/** A delivery receipt for a message we sent. */
export function statusPayload(
  config: WhatsAppConfig,
  params: { providerMessageId: string; status: ReportedStatus; waId: string },
): WebhookStatus {
  return {
    channel: "whatsapp",
    message_uuid: params.providerMessageId,
    to: params.waId,
    from: config.number,
    timestamp: new Date().toISOString(),
    status: STATUS[params.status],
    ...(params.status === "failed"
      ? { error: { title: "1320", detail: "Simulated: the message could not be delivered" } }
      : {}),
  };
}
