/**
 * The WhatsApp gateway's public surface.
 *
 * The rest of the app sends messages through `sendText` and never constructs a
 * transport or a payload itself. Per docs/architecture.md the gateway only moves
 * messages — it holds no opinion about what to say.
 */

import {
  markFailed,
  markSent,
  recordOutbound,
} from "@/lib/conversations/store";
import { serviceWindow } from "@/lib/conversations/types";
import type { Message, MessageAuthor } from "@/lib/conversations/types";
import { getConversation } from "@/lib/conversations/store";

import { resolveConfig, type WhatsAppConfig } from "./config";
import { createCloudTransport } from "./transports/cloud";
import { createMockTransport } from "./transports/mock";
import type { WhatsAppTransport } from "./transports/types";

export { resolveConfig, isSimulatorEnabled } from "./config";
export type { WhatsAppConfig, WhatsAppMode } from "./config";

/**
 * Transports are cheap, but the config check that builds them throws on bad
 * environment values. Resolving once surfaces that at first use rather than on
 * every message.
 */
let cached: { config: WhatsAppConfig; transport: WhatsAppTransport } | undefined;

export function getTransport(): { config: WhatsAppConfig; transport: WhatsAppTransport } {
  if (!cached) {
    const config = resolveConfig();
    const transport =
      config.mode === "cloud" ? createCloudTransport(config) : createMockTransport(config);
    cached = { config, transport };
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
 * it Meta rejects free-form text, and failing here gives a clearer reason than
 * the provider's error code would.
 */
export async function sendText(params: {
  waId: string;
  body: string;
  author: MessageAuthor;
  /** Skips the service-window check. For template sends, which are exempt. */
  allowOutsideWindow?: boolean;
}): Promise<SendOutcome> {
  const { waId, body, author, allowOutsideWindow = false } = params;
  const { transport } = getTransport();

  // A tenant we have never heard from has no open window either, so the check
  // runs whether or not a conversation exists. Meta would reject the send; this
  // fails earlier and says why.
  const conversation = getConversation(waId);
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

  const message = recordOutbound({ waId, author, text: body });
  const result = await transport.sendText({ to: waId, body });

  if (!result.ok) {
    markFailed(message.id, result.error);
    return { ok: false, message, error: result.error, code: "send_failed" };
  }

  markSent(message.id, result.providerMessageId);
  return { ok: true, message };
}
