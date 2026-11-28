/**
 * Inbound webhook authentication.
 *
 * Meta signs every webhook POST with an HMAC-SHA256 of the *raw* request body,
 * keyed with the app secret, and sends it as `X-Hub-Signature-256: sha256=<hex>`.
 *
 * Two things matter and are easy to get wrong:
 *
 *   1. Hash the raw bytes. Parsing JSON and re-serialising it changes key order
 *      and whitespace, and the digest no longer matches.
 *   2. Compare in constant time, so a wrong signature does not leak how much of
 *      it was right.
 *
 * The signature covers the body only — there is no timestamp, so a captured
 * payload stays valid forever and can be replayed. Idempotency by provider
 * message id is what actually defends against that; see conversations/store.ts.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const SIGNATURE_HEADER = "x-hub-signature-256";
const SIGNATURE_PREFIX = "sha256=";

/** Signs a raw body exactly as Meta does. Used by the local simulator. */
export function sign(rawBody: string, appSecret: string): string {
  const digest = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return `${SIGNATURE_PREFIX}${digest}`;
}

export type SignatureResult =
  | { valid: true }
  | { valid: false; reason: string };

/**
 * Verifies the `X-Hub-Signature-256` header against the raw body.
 *
 * @param rawBody the untouched request body, as read by `request.text()`
 * @param header  the header value, or null when absent
 */
export function verifySignature(
  rawBody: string,
  header: string | null,
  appSecret: string,
): SignatureResult {
  if (!header) {
    return { valid: false, reason: `missing ${SIGNATURE_HEADER} header` };
  }
  if (!header.startsWith(SIGNATURE_PREFIX)) {
    return { valid: false, reason: `expected ${SIGNATURE_PREFIX} prefix` };
  }

  const received = Buffer.from(header.slice(SIGNATURE_PREFIX.length), "hex");
  const expected = Buffer.from(
    createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"),
    "hex",
  );

  // timingSafeEqual throws on a length mismatch, so check that first. A hex
  // digest of the wrong length is malformed, not merely incorrect.
  if (received.length !== expected.length) {
    return { valid: false, reason: "signature length mismatch" };
  }
  if (!timingSafeEqual(received, expected)) {
    return { valid: false, reason: "signature mismatch" };
  }
  return { valid: true };
}

/**
 * The webhook GET handshake. Meta calls the endpoint once when the callback URL
 * is saved, with the verify token we configured on the app. We echo
 * `hub.challenge` back as plain text to prove we own the endpoint.
 *
 * @returns the challenge to echo, or null when the request should be rejected
 */
export function resolveVerificationChallenge(
  searchParams: URLSearchParams,
  verifyToken: string,
): string | null {
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode !== "subscribe" || !challenge) return null;
  if (!token) return null;

  // Constant-time compare: the verify token is a shared secret too.
  const a = Buffer.from(token, "utf8");
  const b = Buffer.from(verifyToken, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  return challenge;
}
