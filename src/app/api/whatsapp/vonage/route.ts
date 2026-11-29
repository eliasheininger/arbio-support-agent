/**
 * Vonage's webhook: inbound messages and delivery statuses, both at this url.
 *
 * Same order as the Meta webhook next to it, for the same reasons: raw body,
 * signature, parse, persist, 200, then the agent. Vonage retries anything but a
 * 200 for 24 hours. There is no handshake to answer.
 */

import type { NextRequest } from "next/server";

import { resolveConfig } from "@/lib/whatsapp";
import { receive } from "@/lib/whatsapp/receive";
import { normalizeVonagePayload } from "@/lib/whatsapp/vonage/normalize";
import { verifyVonageWebhook } from "@/lib/whatsapp/vonage/signature";

export async function POST(request: NextRequest): Promise<Response> {
  const { vonage } = resolveConfig();
  if (!vonage) return new Response("Not Found", { status: 404 });

  const rawBody = await request.text();

  const signature = verifyVonageWebhook(
    rawBody,
    { headers: request.headers, searchParams: request.nextUrl.searchParams },
    vonage,
  );
  if (!signature.valid) {
    console.warn(`[whatsapp:vonage] rejected: ${signature.reason}`);
    return new Response("Forbidden", { status: 403 });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    console.error("[whatsapp:vonage] signed payload was not valid JSON");
    return new Response("Bad Request", { status: 400 });
  }

  const payload = normalizeVonagePayload(parsed, vonage.number);
  if (!payload) {
    // 200 stops the retries. The keys say what it was, without its content.
    console.warn(
      `[whatsapp:vonage] ignored a payload with the fields ${Object.keys(Object(parsed)).join(", ")}`,
    );
    return Response.json({ ignored: true });
  }

  for (const number of payload.foreignNumbers) {
    console.warn(`[whatsapp:vonage] ignored a message to +${number}, which is not ours`);
  }
  for (const status of payload.statuses) {
    if (status.status === "failed") {
      console.error(`[whatsapp:vonage] ${status.providerMessageId} failed: ${status.error ?? "no reason given"}`);
    }
  }
  return receive(payload);
}
