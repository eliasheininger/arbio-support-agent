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
  TEXT_BODY_MAX_LENGTH,
  type SendErrorResponse,
  type SendResponse,
  type SendTextRequest,
} from "../types";
import type { SendResult, WhatsAppTransport } from "./types";

const GRAPH_HOST = "https://graph.facebook.com";

/** Transient conditions: rate limits and Meta's own 5xx. Worth retrying. */
function isRetryable(httpStatus: number, code?: number): boolean {
  if (httpStatus >= 500) return true;
  if (httpStatus === 429) return true;
  // 130429 rate limit hit, 131056 pair rate limit, 133016 temporarily unavailable.
  return code === 130429 || code === 131056 || code === 133016;
}

/** Pauses between attempts when Meta cannot be reached. */
const RETRY_DELAYS_MS = [500, 2_000, 5_000];

interface NetworkCause {
  code?: string;
  syscall?: string;
  message?: string;
  /** One entry per address tried, when a host has several. */
  errors?: NetworkCause[];
}

/** `fetch` says only "fetch failed"; the reason is in its cause. */
function networkCause(error: unknown): NetworkCause {
  return ((error as { cause?: unknown } | undefined)?.cause ?? {}) as NetworkCause;
}

/**
 * Whether a send failed before a connection existed. Only then is trying again
 * safe: if the connection broke later, Meta may have accepted the message, and
 * a retry would deliver it twice.
 */
function neverConnected(error: unknown): boolean {
  const cause = networkCause(error);
  if (cause.code === "UND_ERR_CONNECT_TIMEOUT") return true;
  return (cause.errors?.length ? cause.errors : [cause]).every(
    (part) => part.syscall === "connect" || part.syscall === "getaddrinfo",
  );
}

function describeNetworkError(error: unknown): string {
  const cause = networkCause(error);
  const parts = cause.errors?.length ? cause.errors : [cause];
  const reason = parts.map((part) => part.message || part.code).filter(Boolean).join("; ");
  return [String(error), cause.code, reason].filter(Boolean).join(": ");
}

/** `fetch`, trying again while no connection to Meta can be made. */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length || !neverConnected(error)) throw error;
      console.warn(`[whatsapp:cloud] send attempt ${attempt + 1}: ${describeNetworkError(error)}`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/**
 * Tenants who hide their number behind a username are known only by a
 * business-scoped user id ("DE.1349…"). Meta takes those in `recipient`.
 */
function address(waId: string): Pick<SendTextRequest, "to" | "recipient"> {
  return /^[A-Z]{2}\./.test(waId) ? { recipient: waId } : { to: waId };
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
  };
}
