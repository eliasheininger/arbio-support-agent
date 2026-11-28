/**
 * Approving or declining what the agent proposed.
 *
 * This is the other half of the gate. The agent stops at a gated tool and
 * writes a proposal; an operator decides here, and only then does anything
 * happen. Approving starts the work and tells the guest — which is the step
 * that was missing while the agent said "I'll check with the team" and
 * nothing followed.
 */

import type { NextRequest } from "next/server";

import { decideApproval, findApproval } from "@/lib/agent/state";
import { getConversation } from "@/lib/conversations/store";
import { sendText } from "@/lib/whatsapp";

interface DecideBody {
  approvalId?: unknown;
  decision?: unknown;
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: DecideBody;
  try {
    body = (await request.json()) as DecideBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  const approvalId = typeof body.approvalId === "string" ? body.approvalId : "";
  const decision = body.decision === "declined" ? "declined" : "approved";

  if (!approvalId) {
    return Response.json({ error: "approvalId is required" }, { status: 400 });
  }

  const existing = findApproval(approvalId);
  if (!existing) {
    return Response.json({ error: "no such approval" }, { status: 404 });
  }
  if (existing.status !== "pending") {
    // Two operators clicking at once, or a double submit. Not an error: the
    // decision already stands, so say so rather than deciding twice.
    return Response.json({ approval: existing, alreadyDecided: true });
  }

  const outcome = decideApproval(approvalId, decision);
  if (!outcome) {
    return Response.json({ error: "could not decide" }, { status: 409 });
  }

  const conversation = await getConversation(outcome.approval.conversationId);
  let told = false;

  if (conversation && decision === "approved" && outcome.action) {
    // Say what is happening, and nothing more. No time, no cost — those are
    // only relayed once whoever is doing the work has confirmed them.
    const body = `${outcome.action.guestLine ?? "We are working on this"} — I will confirm as soon as it is arranged.`;
    const sent = await sendText({
      waId: conversation.waId,
      body: body.charAt(0).toUpperCase() + body.slice(1),
      author: "agent",
    });
    told = sent.ok;
    if (!sent.ok) {
      console.error(
        `[approvals] telling ${conversation.waId} failed (${sent.code}): ${sent.error}`,
      );
    }
  }

  return Response.json({
    approval: outcome.approval,
    action: outcome.action ?? null,
    guestNotified: told,
  });
}
