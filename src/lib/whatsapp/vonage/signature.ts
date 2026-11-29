/**
 * Authentication of Vonage's webhooks.
 *
 * Vonage sends a JWT in `Authorization: Bearer …`, signed HS256 with the
 * account's signature secret. The body is covered by the `payload_hash` claim.
 *
 * Vonage calls checking that hash optional. Here it is not: without it, one
 * captured token would authenticate any body.
 *
 * The token's age is not checked. A delivery is retried for 24 hours, and what a
 * replay can do is repeat the same body, which the message id already absorbs.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { VonageConfig } from "../config";
import type { SignatureResult } from "../signature";

interface Claims {
  payload_hash?: unknown;
  api_key?: unknown;
}

function decode(segment: string): unknown {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function equal(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * @param rawBody the untouched request body, as read by `request.text()`
 * @param header  the `Authorization` header, or null when absent
 */
function verifyVonageSignature(
  rawBody: string,
  header: string | null,
  account: { apiKey: string; signatureSecret: string },
): SignatureResult {
  const token = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
  if (!token) return { valid: false, reason: "no bearer token" };

  const segments = token.split(".");
  if (segments.length !== 3) return { valid: false, reason: "the token is not a JWT" };
  const [head, payload, signature] = segments;

  const expected = createHmac("sha256", account.signatureSecret)
    .update(`${head}.${payload}`)
    .digest();
  if (!equal(Buffer.from(signature, "base64url"), expected)) {
    return { valid: false, reason: "signature mismatch" };
  }

  let claims: Claims;
  try {
    // The algorithm is fixed above; the header only gets to agree with it.
    if ((decode(head) as { alg?: unknown }).alg !== "HS256") {
      return { valid: false, reason: "the token is not HS256" };
    }
    claims = decode(payload) as Claims;
  } catch {
    return { valid: false, reason: "unreadable token" };
  }

  if (claims.api_key !== account.apiKey) {
    return { valid: false, reason: "signed for another account" };
  }
  if (typeof claims.payload_hash !== "string") {
    return { valid: false, reason: "the token has no payload_hash" };
  }
  const digest = createHash("sha256").update(rawBody, "utf8").digest();
  if (!equal(Buffer.from(claims.payload_hash, "hex"), digest)) {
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

export function verifyVonageWebhook(
  rawBody: string,
  request: { headers: Headers; searchParams: URLSearchParams },
  config: VonageConfig,
): SignatureResult {
  const { apiKey, signatureSecret, webhookToken } = config;
  if (signatureSecret) {
    return verifyVonageSignature(rawBody, request.headers.get("authorization"), {
      apiKey,
      signatureSecret,
    });
  }
  if (webhookToken) return verifyToken(request.searchParams.get("token"), webhookToken);
  return { valid: false, reason: "no secret to check it with" };
}
