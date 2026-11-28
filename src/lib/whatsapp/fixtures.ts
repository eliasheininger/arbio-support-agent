/**
 * Builders for Cloud API payloads, used by the local simulator.
 *
 * These produce byte-for-byte the shape Meta sends, so the simulator drives the
 * production webhook rather than a parallel test-only path. If this file drifts
 * from Meta's format, the webhook stops being tested — which is the point of
 * keeping the builders next to the types they build.
 */

import { randomBytes } from "node:crypto";

import type { WhatsAppConfig } from "./config";
import { simulatedMessageId } from "./simulated";
import type {
  WebhookPayload,
  WebhookMessage,
  WebhookStatus,
  WebhookValue,
} from "./types";

/** Placeholder WhatsApp Business Account id for simulated payloads. */
const MOCK_WABA_ID = "102290129340398";

function unixSeconds(): string {
  return Math.floor(Date.now() / 1000).toString();
}

function envelope(config: WhatsAppConfig, value: Omit<WebhookValue, "messaging_product" | "metadata">): WebhookPayload {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: MOCK_WABA_ID,
        changes: [
          {
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: config.displayPhoneNumber,
                phone_number_id: config.phoneNumberId,
              },
              ...value,
            },
            field: "messages",
          },
        ],
      },
    ],
  };
}

/** An inbound text message, as if a tenant had just typed it. */
export function inboundTextPayload(
  config: WhatsAppConfig,
  params: { waId: string; profileName?: string; body: string; messageId?: string },
): WebhookPayload {
  const message: WebhookMessage = {
    from: params.waId,
    id: params.messageId ?? simulatedMessageId(),
    timestamp: unixSeconds(),
    type: "text",
    text: { body: params.body },
  };

  return envelope(config, {
    contacts: [{ profile: { name: params.profileName }, wa_id: params.waId }],
    messages: [message],
  });
}

/** An inbound image, for the photo-of-the-blocked-sink case. */
export function inboundImagePayload(
  config: WhatsAppConfig,
  params: {
    waId: string;
    profileName?: string;
    caption?: string;
    mediaId?: string;
    mimeType?: string;
  },
): WebhookPayload {
  const message: WebhookMessage = {
    from: params.waId,
    id: simulatedMessageId(),
    timestamp: unixSeconds(),
    type: "image",
    image: {
      id: params.mediaId ?? `mock-media-${randomBytes(6).toString("hex")}`,
      mime_type: params.mimeType ?? "image/png",
      sha256: randomBytes(32).toString("base64"),
      caption: params.caption,
    },
  };

  return envelope(config, {
    contacts: [{ profile: { name: params.profileName }, wa_id: params.waId }],
    messages: [message],
  });
}

/** An inbound voice message. The recording itself is fetched by its media id. */
export function inboundVoicePayload(
  config: WhatsAppConfig,
  params: { waId: string; profileName?: string; mediaId: string; mimeType: string },
): WebhookPayload {
  const message: WebhookMessage = {
    from: params.waId,
    id: simulatedMessageId(),
    timestamp: unixSeconds(),
    type: "audio",
    audio: {
      id: params.mediaId,
      mime_type: params.mimeType,
      sha256: randomBytes(32).toString("base64"),
      voice: true,
    },
  };

  return envelope(config, {
    contacts: [{ profile: { name: params.profileName }, wa_id: params.waId }],
    messages: [message],
  });
}

/** A delivery receipt for a message we sent. */
export function statusPayload(
  config: WhatsAppConfig,
  params: {
    providerMessageId: string;
    status: WebhookStatus["status"];
    waId: string;
  },
): WebhookPayload {
  const status: WebhookStatus = {
    id: params.providerMessageId,
    status: params.status,
    timestamp: unixSeconds(),
    recipient_id: params.waId,
    conversation: {
      id: randomBytes(16).toString("hex"),
      origin: { type: "service" },
    },
    pricing: { billable: true, pricing_model: "CBP", category: "service" },
  };

  return envelope(config, { statuses: [status] });
}
