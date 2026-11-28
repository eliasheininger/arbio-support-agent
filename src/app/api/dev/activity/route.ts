/**
 * Dev only: what the agent has been doing.
 *
 * Returns recent tool calls and turn outcomes, newest first, so the simulator
 * can show the reasoning behind a reply rather than only the reply.
 */

import { connection } from "next/server";

import { clearActivity, recentActivity } from "@/lib/agent/activity";
import { isSimulatorEnabled } from "@/lib/whatsapp";

export async function GET(): Promise<Response> {
  // The log lives in memory, which Next cannot see; without this the route is
  // prerendered once and serves an empty list forever.
  await connection();
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  return Response.json({ activity: recentActivity() });
}

export async function DELETE(): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  clearActivity();
  return Response.json({ cleared: true });
}
