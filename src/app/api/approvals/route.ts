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

import { resolveConversationBooking } from "@/lib/agent/booking";
import {
  completeAction,
  decideApproval,
  ensureStateLoaded,
  findApproval,
  handActionToPerson,
} from "@/lib/agent/state";
import { resolveAccessRelease } from "@/lib/arbio/access-release";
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

  await ensureStateLoaded();

  const approvalId = typeof body.approvalId === "string" ? body.approvalId : "";
  if (body.decision !== "approved" && body.decision !== "declined") {
    return Response.json(
      { error: 'decision must be "approved" or "declined"' },
      { status: 400 },
    );
  }
  const decision = body.decision;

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

  const isInstantAccessCode =
    outcome.action?.action === "request_access_code";

  if (
    conversation &&
    decision === "approved" &&
    outcome.action &&
    !isInstantAccessCode
  ) {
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

  // Some approvals are the work, not a plan for it. Sending a door code,
  // Wi-Fi password, or key box code is one message — the gate existed because
  // anyone can claim to be the guest, and once a human has said yes there is
  // nothing left to arrange. Leaving it "in progress" would strand the guest.
  if (decision === "approved" && outcome.action && isInstantAccessCode) {
    const { action, approval } = outcome;
    const release = resolveAccessRelease(
      approval.subject,
      conversation &&
        resolveConversationBooking(conversation.id, conversation.waId),
    );

    if (!conversation) {
      handActionToPerson(
        action.id,
        approval.subject,
        "The conversation could not be loaded, so nothing was sent.",
      );
    } else if (release.kind === "send") {
      const sent = await sendText({
        waId: conversation.waId,
        body: release.text,
        author: "agent",
      });
      told = sent.ok;
      if (sent.ok) {
        completeAction(action.id, release.update);
      } else {
        handActionToPerson(
          action.id,
          approval.subject,
          `Could not be sent on WhatsApp: ${sent.error}`,
        );
      }
    } else {
      // Nobody can be sent a code that is not on file. The job stays open on a
      // person's desk, and the guest hears that somebody has it. Whoever we
      // could not place is promised nothing.
      handActionToPerson(action.id, approval.subject, release.reason);
      const sent = await sendText({
        waId: conversation.waId,
        body: release.unverified
          ? "A colleague will check this and come back to you here."
          : `A colleague is looking up the ${approval.subject.replace("wifi", "Wi-Fi")} for you and will send it here.`,
        author: "agent",
      });
      told = sent.ok;
    }
  }

  return Response.json({
    approval: outcome.approval,
    action: outcome.action ?? null,
    guestNotified: told,
  });
}
