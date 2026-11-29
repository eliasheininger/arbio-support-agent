/**
 * Vonage Messages API transport.
 *
 *   POST https://<host>/v1/messages
 *
 * The host is Vonage's sandbox or, with a number of our own, api.nexmo.com. The
 * two speak the same protocol. As with Meta, an accepted message is not a
 * delivered one; delivery is reported through the webhook.
 */

import type { VonageConfig } from "../config";
import { TEXT_BODY_MAX_LENGTH } from "../types";
import { describeError } from "../vonage/normalize";
import type { VonageError, VonageSendRequest, VonageSendResponse } from "../vonage/types";
import {
  MEDIA_TIMEOUT_MS,
  describeNetworkError,
  downloadMedia,
  fetchWithRetry,
  isHostedBy,
} from "./http";
import type { MediaResult, SendResult, WhatsAppTransport } from "./types";

/**
 * Pauses when Vonage says we are too fast. The sandbox takes one message per
 * second, which two guests writing at once already exceed. A refused message
 * was not accepted, so sending it again cannot deliver it twice.
 */
const RATE_LIMIT_DELAYS_MS = [1_200, 2_500, 5_000];

function errorMessage(status: number, text: string): string {
  let reason: string | undefined;
  try {
    reason = describeError(JSON.parse(text) as VonageError);
  } catch {
    // Not JSON; the status says enough. The body may be a whole HTML page.
  }
  return [`Vonage ${status}`, reason].filter(Boolean).join(": ");
}

export function createVonageTransport(config: VonageConfig): WhatsAppTransport {
  const endpoint = `https://${config.apiHost}/v1/messages`;
  const credentials = Buffer.from(`${config.apiKey}:${config.apiSecret}`).toString("base64");

  return {
    name: "vonage",

    async sendText({ to, body }): Promise<SendResult> {
      if (body.length > TEXT_BODY_MAX_LENGTH) {
        return {
          ok: false,
          error: `message body is ${body.length} characters; WhatsApp allows ${TEXT_BODY_MAX_LENGTH}`,
          retryable: false,
        };
      }

      const payload: VonageSendRequest = {
        channel: "whatsapp",
        message_type: "text",
        to,
        from: config.number,
        text: body,
      };

      let response: Response;
      try {
        for (let attempt = 0; ; attempt++) {
          response = await fetchWithRetry(endpoint, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json",
              authorization: `Basic ${credentials}`,
            },
            body: JSON.stringify(payload),
            cache: "no-store",
          });
          if (response.status !== 429 || attempt >= RATE_LIMIT_DELAYS_MS.length) break;
          await response.body?.cancel();
          await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_DELAYS_MS[attempt]));
        }
      } catch (cause) {
        return {
          ok: false,
          error: `network error reaching Vonage: ${describeNetworkError(cause)}`,
          retryable: true,
        };
      }

      const text = await response.text();
      if (!response.ok) {
        return {
          ok: false,
          error: errorMessage(response.status, text),
          retryable: response.status === 429 || response.status >= 500,
        };
      }

      let accepted: VonageSendResponse;
      try {
        accepted = JSON.parse(text) as VonageSendResponse;
      } catch {
        return { ok: false, error: `unparseable Vonage response: ${text.slice(0, 200)}`, retryable: false };
      }
      if (!accepted.message_uuid) {
        return {
          ok: false,
          error: `Vonage accepted the request but returned no message id: ${text.slice(0, 200)}`,
          retryable: false,
        };
      }
      return { ok: true, providerMessageId: accepted.message_uuid };
    },

    /**
     * The webhook's url is itself the credential, and works for 48 hours. An
     * account with Enhanced Inbound Media Security answers 401 here, because it
     * wants a token signed by an application, which the sandbox has none of.
     */
    async fetchMedia(url): Promise<MediaResult> {
      if (!isHostedBy(url, ["nexmo.com", "vonage.com"])) {
        return { ok: false, error: "the message has no Vonage media url" };
      }
      try {
        return await downloadMedia(url, {
          cache: "no-store",
          signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
        });
      } catch (cause) {
        return { ok: false, error: `network error fetching media: ${describeNetworkError(cause)}` };
      }
    },
  };
}
