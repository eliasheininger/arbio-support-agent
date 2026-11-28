/**
 * Mock transport: no network, no phone number, no Meta account.
 *
 * It accepts a send, invents a provider message id in Meta's format, and
 * returns. The caller records the message exactly as it would in cloud mode,
 * so the local simulator shows a real transcript produced by the real code
 * path — only the final hop to Meta is missing.
 *
 * Delivery status is not invented here. A mock `delivered` would be a lie about
 * something an operator acts on, so outbound messages stay at `sent` until a
 * status webhook arrives. `POST /api/dev/status` injects one on demand.
 */

import type { WhatsAppConfig } from "../config";
import { getSimulatedMedia, simulatedMessageId } from "../simulated";
import { TEXT_BODY_MAX_LENGTH } from "../types";
import type { MediaResult, SendResult, WhatsAppTransport } from "./types";

export function createMockTransport(config: WhatsAppConfig): WhatsAppTransport {
  return {
    name: "mock",

    async sendText({ to, body }): Promise<SendResult> {
      // Enforced here too, so a message that would fail in production fails in
      // development rather than surfacing after the switch to cloud mode.
      if (body.length > TEXT_BODY_MAX_LENGTH) {
        return {
          ok: false,
          error: `message body is ${body.length} characters; WhatsApp allows ${TEXT_BODY_MAX_LENGTH}`,
          retryable: false,
        };
      }

      if (!to) {
        return { ok: false, error: "no recipient", retryable: false };
      }

      console.log(
        `[whatsapp:mock] ${config.displayPhoneNumber} -> ${to}: ${JSON.stringify(body)}`,
      );

      return { ok: true, providerMessageId: simulatedMessageId() };
    },

    async fetchMedia(mediaId): Promise<MediaResult> {
      const data = getSimulatedMedia(mediaId);
      return data
        ? { ok: true, data }
        : { ok: false, error: `no simulated media ${mediaId}` };
    },
  };
}
