/**
 * The WhatsApp gateway's public surface.
 *
 * The rest of the app sends messages through `sendText` and never constructs a
 * transport or a payload itself. Per docs/architecture.md the gateway only moves
 * messages — it holds no opinion about what to say.
 */

import {
  getConversationByWaId,
  markFailed,
  markSent,
  recordOutbound,
} from "@/lib/conversations/store";
import { serviceWindow } from "@/lib/conversations/types";
import type { Message, MessageAuthor } from "@/lib/conversations/types";

import { resolveConfig, type WhatsAppConfig } from "./config";
import { isSimulatedConversation, isSimulatedMessageId } from "./simulated";
import { createCloudTransport } from "./transports/cloud";
import { createMockTransport } from "./transports/mock";
import { createVonageTransport } from "./transports/vonage";
import type { MediaResult, WhatsAppTransport } from "./transports/types";

export { resolveConfig, isSimulatorEnabled } from "./config";
export type { WhatsAppConfig, WhatsAppMode } from "./config";
export { isSimulatedConversation, isSimulatedMessageId } from "./simulated";

/**
 * Transports are cheap, but the config check that builds them throws on bad
 * environment values. Resolving once surfaces that at first use rather than on
 * every message.
 */
let cached: { config: WhatsAppConfig; transport: WhatsAppTransport } | undefined;

/**
 * Outbound WhatsApp is switched off while the dashboard is public (there is no
 * login): every send — agent replies, an operator's own messages, released
 * door, key-box and Wi-Fi codes — goes to the mock transport, which records it
 * in the transcript and calls nobody. Inbound webhooks still arrive and are
 * verified exactly as before. Set this to false to send through Meta or Vonage
 * again — and put a login back in front of the dashboard first.
 */
export const OUTBOUND_WHATSAPP_DISABLED = true;

function createTransport(config: WhatsAppConfig): WhatsAppTransport {
  if (OUTBOUND_WHATSAPP_DISABLED) return createMockTransport(config);
  if (config.vonage) return createVonageTransport(config.vonage);
  return config.mode === "cloud" ? createCloudTransport(config) : createMockTransport(config);
}

export function getTransport(): { config: WhatsAppConfig; transport: WhatsAppTransport } {
  if (!cached) {
    const config = resolveConfig();
    cached = { config, transport: createTransport(config) };
  }
  return cached;
}

/** Drops the cached transport. Used by tests and after an env change in dev. */
export function resetTransport(): void {
  cached = undefined;
}

export type SendOutcome =
  | { ok: true; message: Message }
  | { ok: false; message?: Message; error: string; code: "window_closed" | "send_failed" };

/**
 * Sends a text message to a tenant and records it.
 *
 * The message is persisted before the send so a failure leaves a visible trace
 * instead of disappearing. The 24-hour service window is checked first: outside
 * it WhatsApp rejects free-form text, and failing here gives a clearer reason than
 * the provider's error code would.
 *
 * A simulated conversation always takes the mock transport, whatever the mode:
 * its tenant is invented, but the number may be someone's.
 */
export async function sendText(params: {
  waId: string;
  body: string;
  author: MessageAuthor;
  /** Skips the service-window check. For template sends, which are exempt. */
  allowOutsideWindow?: boolean;
}): Promise<SendOutcome> {
  const { waId, body, author, allowOutsideWindow = false } = params;
  const { config, transport: configured } = getTransport();

  // A tenant we have never heard from has no open window either, so the check
  // runs whether or not a conversation exists. Meta would reject the send; this
  // fails earlier and says why.
  const conversation = await getConversationByWaId(waId);
  if (!allowOutsideWindow) {
    const window = serviceWindow(conversation ?? {});
    if (!window.open) {
      return {
        ok: false,
        code: "window_closed",
        error: conversation?.lastInboundAt
          ? "the 24-hour customer service window has closed; only an approved template message can be sent"
          : "this tenant has not messaged us, so there is no open service window; only an approved template message can be sent",
      };
    }
  }

  const transport =
    conversation && isSimulatedConversation(conversation)
      ? createMockTransport(config)
      : configured;

  const message = await recordOutbound({ waId, author, text: body });
  const result = await transport.sendText({ to: waId, body });

  if (!result.ok) {
    await markFailed(message.id, result.error);
    return { ok: false, message, error: result.error, code: "send_failed" };
  }

  await markSent(message.id, result.providerMessageId);
  return { ok: true, message };
}

/**
 * Downloads the file of an inbound message. A simulated message has its file
 * here, not at the provider, whatever the mode.
 */
export async function fetchMedia(message: Message): Promise<MediaResult> {
  if (!message.media) return { ok: false, error: "the message has no media" };
  const { config, transport: configured } = getTransport();
  const transport = isSimulatedMessageId(message.providerMessageId)
    ? createMockTransport(config)
    : configured;
  return transport.fetchMedia(message.media.providerId);
}
