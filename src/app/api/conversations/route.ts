/**
 * The transcript, for the dashboard and the simulator.
 *
 * Returns every conversation with its full message list. That is fine at
 * hackathon scale and wrong at any other — the dashboard will want pagination
 * and a single-conversation endpoint.
 */

import { connection } from "next/server";

import { listConversations } from "@/lib/conversations/store";
import { serviceWindow } from "@/lib/conversations/types";
import { isSimulatedConversation, resolveConfig } from "@/lib/whatsapp";

export async function GET(): Promise<Response> {
  // Cache Components is enabled (next.config.ts), so a GET handler is
  // prerendered unless it declares that it needs a request. Reading the store
  // (memory or Postgres) is invisible to Next, so say so explicitly — without
  // this the route is built once and serves a frozen, empty transcript.
  await connection();

  const config = resolveConfig();
  const conversations = (await listConversations()).map((conversation) => ({
    ...conversation,
    serviceWindow: serviceWindow(conversation),
    simulated: isSimulatedConversation(conversation),
  }));

  return Response.json({
    mode: config.mode,
    businessPhoneNumber: config.displayPhoneNumber,
    conversations,
  });
}
