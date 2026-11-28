/**
 * Delivers a simulated payload to our own webhook, signed as Meta would sign it.
 *
 * This is the whole trick behind developing without a phone number. Rather than
 * a test-only code path that writes to the store directly, the simulator makes a
 * real signed HTTP request to the real endpoint. Signature verification,
 * parsing, normalisation, idempotency, persistence, and the agent hand-off all
 * run exactly as they will in production.
 *
 * Which means the simulator catches the mistakes that matter: a signature
 * computed over re-serialised JSON, a payload shape we misread, a duplicate that
 * replies twice.
 */

import type { WhatsAppConfig } from "./config";
import { sign } from "./signature";
import { SIGNATURE_HEADER } from "./signature";
import type { WebhookPayload } from "./types";

export interface DeliveryOutcome {
  ok: boolean;
  status: number;
  body: string;
  /** The exact bytes that were signed and sent, for display in the simulator. */
  payload: string;
}

export async function deliverToWebhook(
  payload: WebhookPayload,
  config: WhatsAppConfig,
  origin: string,
): Promise<DeliveryOutcome> {
  // Serialise once. The signature must cover these exact bytes, so the same
  // string is both hashed and sent — never re-stringified in between.
  const rawBody = JSON.stringify(payload);
  const signature = sign(rawBody, config.appSecret);

  const response = await fetch(`${origin}/api/whatsapp/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER]: signature,
    },
    body: rawBody,
    cache: "no-store",
  });

  return {
    ok: response.ok,
    status: response.status,
    body: await response.text(),
    payload: rawBody,
  };
}
