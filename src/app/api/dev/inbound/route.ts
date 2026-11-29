/**
 * Dev only: pretend a tenant sent a WhatsApp message.
 *
 * Builds a genuine Cloud API payload, signs it with the app secret, and POSTs
 * it to `/api/whatsapp/webhook` — the same endpoint Meta calls. Nothing here is
 * a shortcut past the production path; it only stands in for Meta's servers.
 *
 * Unreachable in a production build unless WHATSAPP_MODE is explicitly "mock".
 * Refuses a number that has a real WhatsApp conversation: a forged message must
 * not end up in a real tenant's transcript, nor have the agent answer them.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";

import type { NextRequest } from "next/server";

import { getConversationByWaId } from "@/lib/conversations/store";
import {
  isSimulatedConversation,
  isSimulatedMessageId,
  isSimulatorEnabled,
  resolveConfig,
} from "@/lib/whatsapp";
import {
  inboundImagePayload,
  inboundTextPayload,
  inboundVoicePayload,
} from "@/lib/whatsapp/fixtures";
import { putSimulatedMedia } from "@/lib/whatsapp/simulated";
import { deliverToWebhook } from "@/lib/whatsapp/simulator";
import { VOICE_MAX_BYTES } from "@/lib/whatsapp/types";

interface InboundBody {
  waId?: unknown;
  profileName?: unknown;
  body?: unknown;
  kind?: unknown;
  caption?: unknown;
  /** For `kind: "voice"`: the recording, base64, and its type. */
  audio?: unknown;
  mimeType?: unknown;
  /** Reuse a message id to prove duplicates are ignored. */
  messageId?: unknown;
}

/** The simulator's photo, so saving one runs on real bytes. */
async function putSamplePhoto(): Promise<string> {
  const file = await readFile(path.join(process.cwd(), "public/mock/bathroom.png"));
  return putSimulatedMedia(new Uint8Array(file).buffer);
}

export async function POST(request: NextRequest): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  const config = resolveConfig();

  let input: InboundBody;
  try {
    input = (await request.json()) as InboundBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  const waId = typeof input.waId === "string" ? input.waId.trim() : "";
  if (!waId) {
    return Response.json({ error: "waId is required" }, { status: 400 });
  }

  const messageId = typeof input.messageId === "string" ? input.messageId : undefined;
  if (messageId !== undefined && !isSimulatedMessageId(messageId)) {
    return Response.json(
      { error: "messageId must be the id of a simulated message" },
      { status: 400 },
    );
  }

  const existing = await getConversationByWaId(waId);
  if (existing && !isSimulatedConversation(existing)) {
    return Response.json(
      { error: `+${waId} has a real WhatsApp conversation; use another number` },
      { status: 409 },
    );
  }

  const profileName =
    typeof input.profileName === "string" && input.profileName.trim().length > 0
      ? input.profileName.trim()
      : undefined;
  const kind = input.kind === "image" || input.kind === "voice" ? input.kind : "text";

  let recording: ArrayBuffer | undefined;
  if (kind === "voice") {
    const bytes = Buffer.from(typeof input.audio === "string" ? input.audio : "", "base64");
    if (bytes.byteLength === 0 || bytes.byteLength > VOICE_MAX_BYTES) {
      return Response.json(
        { error: `audio must be base64 and at most ${VOICE_MAX_BYTES} bytes` },
        { status: 400 },
      );
    }
    recording = new Uint8Array(bytes).buffer;
  }

  const payload = recording
    ? inboundVoicePayload(config, {
        waId,
        profileName,
        mediaUrl: putSimulatedMedia(recording),
        mimeType: typeof input.mimeType === "string" ? input.mimeType : "audio/wav",
      })
    : kind === "image"
      ? inboundImagePayload(config, {
          waId,
          profileName,
          mediaUrl: await putSamplePhoto(),
          mimeType: "image/png",
          caption: typeof input.caption === "string" ? input.caption : undefined,
        })
      : inboundTextPayload(config, {
          waId,
          profileName,
          body: typeof input.body === "string" ? input.body : "",
          messageId,
        });

  const outcome = await deliverToWebhook(payload, config, request.nextUrl.origin);
  return Response.json(outcome, { status: outcome.ok ? 200 : 502 });
}
