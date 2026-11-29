/**
 * Vonage's WhatsApp webhook.
 *
 *   POST  inbound messages and delivery receipts
 *
 * The POST handler does as little as possible before returning 200. Vonage
 * retries on a slow or failing response, and a retry means the same message
 * arrives again — so the handler verifies, normalises, persists, and returns,
 * then saves media, transcribes voice, and runs the agent in `after()`.
 *
 * Order matters and is not negotiable:
 *
 *   1. read the raw body            (the JWT payload_hash covers exact bytes)
 *   2. verify the signature/token   (unverified payloads are dropped unparsed)
 *   3. parse and normalise
 *   4. persist, skipping duplicates
 *   5. respond 200
 *   6. save photos, transcribe voice, and hand new messages to the agent
 */

import { after } from "next/server";
import type { NextRequest } from "next/server";

import { handleInboundMessage } from "@/lib/agent/inbound";
import { applyDeliveryStatus, recordInbound } from "@/lib/conversations/store";
import { transcribeIfVoice } from "@/lib/speech/transcribe";
import { saveIfImage } from "@/lib/storage/chat-images";
import { resolveConfig } from "@/lib/whatsapp";
import { normalizePayload } from "@/lib/whatsapp/normalize";
import { verifyWebhook } from "@/lib/whatsapp/signature";

export async function POST(request: NextRequest): Promise<Response> {
  const config = resolveConfig();

  // 1. Raw bytes. Reading the body any other way breaks payload_hash.
  const rawBody = await request.text();

  // 2. Authenticate before parsing. An unverified payload is not data we trust
  //    enough to hand to a JSON parser, let alone to the agent.
  const auth = verifyWebhook(
    rawBody,
    {
      authorization: request.headers.get("authorization"),
      token: request.nextUrl.searchParams.get("token"),
    },
    config,
  );
  if (!auth.valid) {
    console.warn(`[whatsapp:webhook] rejected: ${auth.reason}`);
    return new Response("Forbidden", { status: 403 });
  }

  // 3. Parse and normalise.
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    // Authenticated but malformed. Retrying will not help, so do not ask Vonage to.
    console.error("[whatsapp:webhook] authenticated payload was not valid JSON");
    return new Response("Bad Request", { status: 400 });
  }

  const normalized = normalizePayload(parsed, config.number);
  if (!normalized) {
    // A notification for another channel or event we do not handle. 200 stops retries.
    return Response.json({ ignored: true });
  }

  if (normalized.kind === "foreign") {
    console.warn(
      `[whatsapp:webhook] ignored a message for ${normalized.number}, which is not ours`,
    );
    return Response.json({ ignored: true });
  }

  // 4. Persist.
  if (normalized.kind === "status") {
    await applyDeliveryStatus(
      normalized.status.providerMessageId,
      normalized.status.status,
      normalized.status.error,
    );
    return Response.json({ received: 0, recorded: 0, statuses: 1 });
  }

  const result = await recordInbound(normalized.message);
  if (result.status !== "recorded") {
    console.log(`[whatsapp:webhook] duplicate ${result.providerMessageId}, skipped`);
    return Response.json({ received: 1, recorded: 0, statuses: 0 });
  }

  // 6. Media download, transcription, and agent turn run after the response.
  const { message, conversation } = result;
  after(() => saveIfImage(message));
  after(async () => {
    const readable = await transcribeIfVoice(message);
    try {
      await handleInboundMessage(readable, conversation);
    } catch (cause) {
      console.error(`[whatsapp:webhook] agent turn failed for ${message.id}:`, cause);
    }
  });

  // 5. Acknowledge.
  return Response.json({ received: 1, recorded: 1, statuses: 0 });
}
