/**
 * Meta's WhatsApp webhook.
 *
 *   GET   the one-time handshake Meta performs when the callback URL is saved
 *   POST  inbound messages and delivery receipts
 *
 * The POST handler does as little as possible before returning 200. Meta
 * retries aggressively on a slow or failing response, and a retry means the
 * same message arrives again — so the handler verifies, normalises, persists,
 * and returns, then runs the agent in `after()`, off the response path.
 *
 * Order matters and is not negotiable:
 *
 *   1. read the raw body            (the signature covers exact bytes)
 *   2. verify the signature         (unverified payloads are dropped unparsed)
 *   3. parse and normalise
 *   4. persist, skipping duplicates
 *   5. respond 200
 *   6. hand new messages to the agent
 *
 * Steps 4 to 6 are in lib/whatsapp/receive.ts, shared with Vonage's webhook.
 */

import type { NextRequest } from "next/server";

import { isSimulatedMessageId, resolveConfig } from "@/lib/whatsapp";
import { isWebhookPayload, normalizePayload } from "@/lib/whatsapp/normalize";
import { receive } from "@/lib/whatsapp/receive";
import { SIGNATURE_HEADER, resolveVerificationChallenge, verifySignature } from "@/lib/whatsapp/signature";

/**
 * Meta's handshake. We echo `hub.challenge` as plain text once the verify token
 * matches, which is how Meta confirms we own the endpoint.
 *
 * A mismatch is 403 with no detail — the token is a shared secret, and a
 * descriptive error would help someone guess it.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const config = resolveConfig();
  const challenge = resolveVerificationChallenge(
    request.nextUrl.searchParams,
    config.verifyToken,
  );

  if (!challenge) {
    console.warn("[whatsapp:webhook] verification rejected");
    return new Response("Forbidden", { status: 403 });
  }

  return new Response(challenge, {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  const config = resolveConfig();

  // 1. Raw bytes. Reading the body any other way breaks the signature check.
  const rawBody = await request.text();

  // 2. Authenticate before parsing. An unverified payload is not data we trust
  //    enough to hand to a JSON parser, let alone to the agent.
  const signature = verifySignature(
    rawBody,
    request.headers.get(SIGNATURE_HEADER),
    config.appSecret,
  );
  if (!signature.valid) {
    console.warn(`[whatsapp:webhook] rejected: ${signature.reason}`);
    return new Response("Forbidden", { status: 403 });
  }

  // 3. Parse and normalise.
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    // Signed but malformed. Retrying will not help, so do not ask Meta to.
    console.error("[whatsapp:webhook] signed payload was not valid JSON");
    return new Response("Bad Request", { status: 400 });
  }

  if (!isWebhookPayload(parsed)) {
    // A notification for something we do not handle. 200 stops the retries.
    return Response.json({ ignored: true });
  }

  const { inbound, statuses, foreignNumbers } = normalizePayload(parsed, config.phoneNumberId);
  for (const id of foreignNumbers) {
    console.warn(`[whatsapp:webhook] ignored a change for phone number id ${id}, which is not ours`);
  }

  // Replies go out through Vonage in that mode, from another number than the one
  // a tenant wrote to at Meta. The simulator still delivers here.
  const ours =
    config.mode === "vonage"
      ? inbound.filter((input) => isSimulatedMessageId(input.providerMessageId))
      : inbound;
  if (ours.length < inbound.length) {
    console.warn("[whatsapp:webhook] ignored a message from Meta; the provider is Vonage");
  }

  // 4. to 6. The same for every provider.
  return receive({ inbound: ours, statuses });
}
