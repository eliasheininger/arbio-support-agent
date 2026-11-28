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

import {
  completeAction,
  decideApproval,
  ensureStateLoaded,
  findApproval,
} from "@/lib/agent/state";
import { snapshotNow } from "@/lib/arbio/data";
import {
  findReservationsByPhone,
  getAccessCodesForReservation,
} from "@/lib/arbio/queries";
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

  // Some approvals are the work, not a plan for it. Sending a door code is
  // one message — the gate existed because anyone can claim to be the guest,
  // and once a human has said yes there is nothing left to arrange. Leaving
  // it "in progress" would strand the guest in the stairwell.
  if (
    conversation &&
    decision === "approved" &&
    outcome.action?.action === "request_access_code"
  ) {
    const reservation = findReservationsByPhone(conversation.waId)[0];
    const codes = reservation
      ? getAccessCodesForReservation(reservation.reservationId)
      : [];
    // Pick by the window the code is good for, not by its status label: the
    // dataset marks a code "scheduled" right up until check-in, so matching
    // on "active" finds nothing.
    //
    // Compared by date rather than by the minute. The snapshot is pinned to
    // one morning while the situations play out across the day — S02's guest
    // arrives at 23:40 on a code valid from 15:00 — so a minute-precise test
    // against a 10:00 clock would refuse a code that is good tonight.
    const today = snapshotNow().toISOString().slice(0, 10);
    const valid = codes.filter((code) => {
      const from = code.validFrom?.slice(0, 10) ?? "0000-00-00";
      const until = code.validUntil?.slice(0, 10) ?? "9999-99-99";
      return from <= today && today <= until;
    });
    const usable = valid[0];

    if (usable?.code) {
      const sent = await sendText({
        waId: conversation.waId,
        body: `Your code is ${usable.code}. Enter it on the keypad and press the check mark.`,
        author: "agent",
      });
      completeAction(
        outcome.action.id,
        sent.ok
          ? "Code sent to the guest."
          : "Could not send the code to the guest.",
        sent.ok ? "done" : "failed",
      );
    } else {
      completeAction(
        outcome.action.id,
        codes.length === 0
          ? "No access code on file for this booking — it has to be arranged another way."
          : "A code exists but is not valid yet or has expired — check the dates.",
        "failed",
      );
    }
  }

  return Response.json({
    approval: outcome.approval,
    action: outcome.action ?? null,
    guestNotified: told,
  });
}
