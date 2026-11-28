/**
 * Outbound send, for an operator taking over a conversation.
 *
 * The agent does not use this route — it calls `sendText` directly. This exists
 * for the dashboard's reply box and for the simulator's "reply as operator".
 */

import type { NextRequest } from "next/server";

import { sendText } from "@/lib/whatsapp";

interface SendBody {
  waId?: unknown;
  body?: unknown;
}

export async function POST(request: NextRequest): Promise<Response> {
  let payload: SendBody;
  try {
    payload = (await request.json()) as SendBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  const waId = typeof payload.waId === "string" ? payload.waId.trim() : "";
  const body = typeof payload.body === "string" ? payload.body : "";

  if (!waId) {
    return Response.json({ error: "waId is required" }, { status: 400 });
  }
  if (body.trim().length === 0) {
    return Response.json({ error: "body is required" }, { status: 400 });
  }

  const outcome = await sendText({ waId, body, author: "operator" });

  if (!outcome.ok) {
    // 409 for a closed service window: the request was well formed, the state
    // of the conversation is what makes it impossible. 502 for a provider fault.
    const status = outcome.code === "window_closed" ? 409 : 502;
    return Response.json(
      { error: outcome.error, code: outcome.code, message: outcome.message },
      { status },
    );
  }

  return Response.json({ message: outcome.message });
}
