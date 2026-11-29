/**
 * Meta WhatsApp Cloud API transport.
 *
 *   POST https://graph.facebook.com/<version>/<phone-number-id>/messages
 *
 * A 200 means Meta accepted the message, not that it arrived. Delivery is
 * reported later through status webhooks, which is why outbound messages sit at
 * `sent` until one lands.
 */

import type { WhatsAppConfig } from "../config";
import {
  MEDIA_MAX_BYTES,
  TEXT_BODY_MAX_LENGTH,
  type MediaResponse,
  type SendErrorResponse,
  type SendResponse,
  type SendTextRequest,
} from "../types";
import {
  MEDIA_TIMEOUT_MS,
  MEDIA_TOO_LARGE,
  describeNetworkError,
  downloadMedia,
  fetchWithRetry,
  isHostedBy,
} from "./http";
import type { MediaResult, SendResult, WhatsAppTransport } from "./types";

const GRAPH_HOST = "https://graph.facebook.com";

/** Transient conditions: rate limits and Meta's own 5xx. Worth retrying. */
function isRetryable(httpStatus: number, code?: number): boolean {
  if (httpStatus >= 500) return true;
  if (httpStatus === 429) return true;
  // 130429 rate limit hit, 131056 pair rate limit, 133016 temporarily unavailable.
  return code === 130429 || code === 131056 || code === 133016;
}

/**
 * Tenants who hide their number behind a username are known only by a
 * business-scoped user id ("DE.1349…"). Meta takes those in `recipient`.
 */
function address(waId: string): Pick<SendTextRequest, "to" | "recipient"> {
  return /^[A-Z]{2}\./.test(waId) ? { recipient: waId } : { to: waId };
}

/**
 * Meta serves media from its own hosts. The download carries our access token,
 * so it goes nowhere else, whatever url comes back.
 */
function isMetaHost(url: string): boolean {
  return isHostedBy(url, ["fbsbx.com", "facebook.com", "whatsapp.net"]);
}

function graphError(status: number, text: string): string {
  try {
    const { error } = JSON.parse(text) as SendErrorResponse;
    if (error?.message) return `Cloud API ${status}: ${error.message}`;
  } catch {
    // Not JSON; the status says enough. The body may be a whole HTML page.
  }
  return `Cloud API ${status}`;
}

export function createCloudTransport(config: WhatsAppConfig): WhatsAppTransport {
  const endpoint = `${GRAPH_HOST}/${config.graphApiVersion}/${config.phoneNumberId}/messages`;

  return {
    name: "cloud",

    async sendText({ to, body }): Promise<SendResult> {
      if (body.length > TEXT_BODY_MAX_LENGTH) {
        return {
          ok: false,
          error: `message body is ${body.length} characters; WhatsApp allows ${TEXT_BODY_MAX_LENGTH}`,
          retryable: false,
        };
      }

      const payload: SendTextRequest = {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        ...address(to),
        type: "text",
        // Link previews are off: tenant messages are untrusted, and a preview
        // would have Meta fetch whatever URL ends up echoed into a reply.
        text: { body, preview_url: false },
      };

      let response: Response;
      try {
        response = await fetchWithRetry(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.accessToken}`,
          },
          body: JSON.stringify(payload),
          // Never cache a send.
          cache: "no-store",
        });
      } catch (cause) {
        return {
          ok: false,
          error: `network error reaching the Cloud API: ${describeNetworkError(cause)}`,
          retryable: true,
        };
      }

      const text = await response.text();

      if (!response.ok) {
        let code: number | undefined;
        let message = text;
        try {
          const parsed = JSON.parse(text) as SendErrorResponse;
          code = parsed.error?.code;
          message = parsed.error?.message ?? text;
          if (parsed.error?.error_data?.details) {
            message += ` (${parsed.error.error_data.details})`;
          }
        } catch {
          // Non-JSON error body; the raw text is the best we have.
        }
        return {
          ok: false,
          error: `Cloud API ${response.status}: ${message}`,
          retryable: isRetryable(response.status, code),
        };
      }

      let parsed: SendResponse;
      try {
        parsed = JSON.parse(text) as SendResponse;
      } catch {
        return { ok: false, error: `unparseable Cloud API response: ${text}`, retryable: false };
      }

      const providerMessageId = parsed.messages?.[0]?.id;
      if (!providerMessageId) {
        return {
          ok: false,
          error: `Cloud API accepted the request but returned no message id: ${text}`,
          retryable: false,
        };
      }

      return { ok: true, providerMessageId };
    },

    async fetchMedia(mediaId): Promise<MediaResult> {
      const authorized = (): RequestInit => ({
        headers: { authorization: `Bearer ${config.accessToken}` },
        cache: "no-store",
        signal: AbortSignal.timeout(MEDIA_TIMEOUT_MS),
      });

      try {
        // The webhook carries only an id. Meta exchanges it for a short-lived
        // url, and only for media sent to the number we name.
        const lookup = await fetchWithRetry(
          `${GRAPH_HOST}/${config.graphApiVersion}/${encodeURIComponent(mediaId)}` +
            `?phone_number_id=${config.phoneNumberId}`,
          authorized(),
        );
        const text = await lookup.text();
        if (!lookup.ok) return { ok: false, error: graphError(lookup.status, text) };

        const { url, file_size: size } = JSON.parse(text) as MediaResponse;
        if (!url || !isMetaHost(url)) {
          return { ok: false, error: "the Cloud API returned no usable media url" };
        }
        if (size !== undefined && size > MEDIA_MAX_BYTES) {
          return { ok: false, error: MEDIA_TOO_LARGE };
        }

        return await downloadMedia(url, authorized());
      } catch (cause) {
        return {
          ok: false,
          error: `network error fetching media: ${describeNetworkError(cause)}`,
        };
      }
    },
  };
}
