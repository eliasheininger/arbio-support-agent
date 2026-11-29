/**
 * Inbound webhook authentication.
 *
 * Vonage sends a JWT in `Authorization: Bearer …`, signed HS256 with the
 * account's signature secret. The body is covered by the `payload_hash` claim.
 *
 * Three things matter and are easy to get wrong:
 *
 *   1. Hash the raw bytes. Parsing JSON and re-serialising it changes key order
 *      and whitespace, and the digest no longer matches.
 *   2. Check `payload_hash`. Vonage calls that optional; without it, one
 *      captured token would authenticate any body.
 *   3. Compare in constant time, so a wrong signature does not leak how much of
 *      it was right.
 *
 * The token's age is not checked: Vonage retries a delivery for 24 hours. A
 * replay can only repeat the same body, and idempotency by provider message id
 * absorbs that; see conversations/store.ts.
 */

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { WhatsAppConfig } from "./config";

export type SignatureResult =
  | { valid: true }
  | { valid: false; reason: string };

interface Account {
  apiKey: string;
  signatureSecret: string;
}

function sha256(body: string): Buffer {
  return createHash("sha256").update(body, "utf8").digest();
}

function hmac(content: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(content).digest();
}

function equal(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The `Authorization` header Vonage would send. Used by the local simulator. */
export function sign(rawBody: string, { apiKey, signatureSecret }: Account): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({
      iat: Math.floor(Date.now() / 1000),
      jti: randomUUID(),
      iss: "Vonage",
      payload_hash: sha256(rawBody).toString("hex"),
      api_key: apiKey,
    }),
  ].join(".");
  return `Bearer ${content}.${hmac(content, signatureSecret).toString("base64url")}`;
}

function decode(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function verifySignature(
  rawBody: string,
  header: string | null,
  { apiKey, signatureSecret }: Account,
): SignatureResult {
  const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
  if (!token) return { valid: false, reason: "no bearer token" };

  const segments = token.split(".");
  if (segments.length !== 3) return { valid: false, reason: "the token is not a JWT" };
  const [head, payload, signature] = segments;

  if (!equal(Buffer.from(signature, "base64url"), hmac(`${head}.${payload}`, signatureSecret))) {
    return { valid: false, reason: "signature mismatch" };
  }

  let claims: { payload_hash?: unknown; api_key?: unknown };
  try {
    // The algorithm is fixed above; the header only gets to agree with it.
    if ((decode(head) as { alg?: unknown }).alg !== "HS256") {
      return { valid: false, reason: "the token is not HS256" };
    }
    claims = decode(payload) as typeof claims;
  } catch {
    return { valid: false, reason: "unreadable token" };
  }

  if (claims.api_key !== apiKey) return { valid: false, reason: "signed for another account" };
  if (typeof claims.payload_hash !== "string") {
    return { valid: false, reason: "the token has no payload_hash" };
  }
  if (!equal(Buffer.from(claims.payload_hash, "hex"), sha256(rawBody))) {
    return { valid: false, reason: "the body does not match payload_hash" };
  }
  return { valid: true };
}

/**
 * The weaker alternative, for an account whose signature secret is not at hand:
 * a token only Vonage and we know, in the url. TLS protects it and the body.
 */
function verifyToken(received: string | null, expected: string): SignatureResult {
  return received !== null && equal(Buffer.from(received), Buffer.from(expected))
    ? { valid: true }
    : { valid: false, reason: "wrong or missing token in the url" };
}

/**
 * Whether a webhook request comes from Vonage.
 *
 * @param rawBody the untouched request body, as read by `request.text()`
 */
export function verifyWebhook(
  rawBody: string,
  request: { authorization: string | null; token: string | null },
  { apiKey, signatureSecret, webhookToken }: WhatsAppConfig,
): SignatureResult {
  if (signatureSecret) {
    return verifySignature(rawBody, request.authorization, { apiKey, signatureSecret });
  }
  if (webhookToken) return verifyToken(request.token, webhookToken);
  return { valid: false, reason: "no secret to check it with" };
}
