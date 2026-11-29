import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "node:test";

import { NextRequest } from "next/server";

import { POST as actionsPost } from "@/app/api/actions/route";
import {
  closeCase,
  completeAction,
  createApproval,
  decideApproval,
  findAction,
  findApproval,
  getAgentState,
  recordHandover,
} from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import type { ToolContext } from "@/lib/agent/tools/types";

before(() => {
  delete process.env.DATABASE_URL;
});

function ctx(conversationId = `test-${randomUUID()}`): ToolContext {
  return {
    conversationId,
    waId: "4915100000000",
    unitId: "unt-a80ad179fd0b",
  };
}

describe("Job cancellation workflow", () => {
  it("auto-withdraws a pending approval when the problem resolves itself and unblocks closing", async () => {
    const context = ctx();
    const pending = createApproval({
      conversationId: context.conversationId,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Blocked kitchen sink",
      channel: "phone",
      party: {
        name: "Müller Sanitär",
        detail: "Plumber",
        contact: "+49 30 5551234",
      },
      facts: [{ label: "Urgency", value: "high" }],
    });

    assert.equal(getAgentState(context.conversationId).needsAttention, true);
    assert.equal(closeCase(context.conversationId).closed, false);

    const cancelTool = TOOLS_BY_NAME.get("cancel_job")!;
    const outcome = await cancelTool.execute(
      {
        subject: "plumber",
        reason: "Guest confirmed the sink is draining again",
      },
      context,
    );

    assert.equal(outcome.kind, "result");
    const out = outcome.output as {
      cancelled: boolean;
      withdrawnApproval?: { id: string };
    };
    assert.equal(out.cancelled, true);
    assert.equal(out.withdrawnApproval?.id, pending.id);

    const updated = findApproval(pending.id);
    assert.equal(updated?.status, "withdrawn");
    assert.equal(
      updated?.withdrawnReason,
      "Guest confirmed the sink is draining again",
    );
    assert.equal(getAgentState(context.conversationId).needsAttention, false);
    assert.equal(closeCase(context.conversationId).closed, true);
  });

  it("gates cancellation behind human approval once a vendor dispatch was already approved", async () => {
    const context = ctx();
    const approval = createApproval({
      conversationId: context.conversationId,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Leaking pipe",
      channel: "phone",
      party: {
        name: "Haustechnik Kowalczyk",
        detail: "Plumber",
        contact: "+49 30 5550199",
      },
      facts: [{ label: "Urgency", value: "urgent" }],
    });
    const approved = decideApproval(approval.id, "approved");
    assert.ok(approved?.action, "expected in_progress action");
    const dispatchActionId = approved.action.id;

    // Problem resolves itself while the dispatch is in progress.
    const cancelTool = TOOLS_BY_NAME.get("cancel_job")!;
    const outcome = await cancelTool.execute(
      {
        subject: "plumber",
        reason: "Leak stopped after tightening the valve",
      },
      context,
    );

    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.action, "cancel_job");
    assert.equal(outcome.proposal.targetActionId, dispatchActionId);
    assert.equal(outcome.proposal.channel, "phone");
    assert.equal(outcome.proposal.party?.contact, "+49 30 5550199");

    // Store and approve the cancellation proposal.
    const cancelApproval = createApproval({
      conversationId: context.conversationId,
      ...outcome.proposal,
    });
    const cancelDecided = decideApproval(cancelApproval.id, "approved");
    assert.ok(cancelDecided?.action, "expected cancellation action");
    assert.equal(cancelDecided.action.action, "cancel_job");
    assert.match(cancelDecided.action.label, /Call to cancel/i);

    // Original dispatch action is now marked cancelled so only the cancel call
    // remains open.
    assert.equal(findAction(dispatchActionId)?.status, "cancelled");
    assert.equal(closeCase(context.conversationId).closed, false);

    // Operator confirms the vendor was called off.
    completeAction(cancelDecided.action.id, "Vendor cancelled, no fee", "done");
    assert.equal(closeCase(context.conversationId).closed, true);
  });

  it("gates cancellation even after a vendor dispatch was already marked done", async () => {
    const context = ctx();
    const approval = createApproval({
      conversationId: context.conversationId,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Blocked drain",
      channel: "phone",
      party: { name: "Müller Sanitär", detail: "Plumber" },
      facts: [],
    });
    const decided = decideApproval(approval.id, "approved")!;
    completeAction(decided.action!.id, "Arriving at 16:00", "done");

    const cancelTool = TOOLS_BY_NAME.get("cancel_job")!;
    const outcome = await cancelTool.execute(
      {
        targetId: decided.action!.id,
        reason: "Guest cleared the drain themselves",
      },
      context,
    );

    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.targetActionId, decided.action!.id);
    assert.ok(
      outcome.proposal.facts.some((f) =>
        f.value.includes("Already confirmed / dispatched"),
      ),
    );
  });

  it("persists raise_job, exposes it via get_case_requests without PII, and cancels it automatically", async () => {
    const context = ctx();
    const raiseTool = TOOLS_BY_NAME.get("raise_job")!;
    const raised = await raiseTool.execute(
      {
        department: "maintenance",
        summary: "Kitchen sink slow drain",
        priority: "medium",
        details: "Guest tried plunger",
      },
      context,
    );
    assert.equal(raised.kind, "result");
    const jobId = (raised.output as { job: { id: string } }).job.id;
    assert.ok(jobId);

    // Add a pending approval with a phone contact to verify get_case_requests
    // never leaks contact PII to the model.
    createApproval({
      conversationId: context.conversationId,
      action: "dispatch_vendor",
      subject: "Locksmith",
      title: "Someone needs to call a locksmith",
      rationale: "Jamming cylinder",
      channel: "phone",
      party: {
        name: "Schlüsseldienst Mitte",
        contact: "+49 30 99988877",
      },
      facts: [],
    });

    const requestsTool = TOOLS_BY_NAME.get("get_case_requests")!;
    const reqOutcome = await requestsTool.execute({}, context);
    assert.equal(reqOutcome.kind, "result");
    const serialized = JSON.stringify(reqOutcome.output);
    assert.ok(serialized.includes(jobId), "raised job should be visible");
    assert.ok(
      !serialized.includes("+49 30 99988877"),
      "get_case_requests must not leak raw vendor contacts",
    );

    // Cancel the internal raised job directly by ID.
    const cancelTool = TOOLS_BY_NAME.get("cancel_job")!;
    const cancelOutcome = await cancelTool.execute(
      { targetId: jobId, reason: "Drain cleared on its own" },
      context,
    );
    assert.equal(cancelOutcome.kind, "result");
    assert.equal((cancelOutcome.output as { cancelled: boolean }).cancelled, true);
    assert.equal(
      getAgentState(context.conversationId).jobs?.find((j) => j.id === jobId)
        ?.status,
      "cancelled",
    );
  });

  it("lets operators cancel an action via POST /api/actions without notifying the guest by default", async () => {
    const conversationId = `test-${randomUUID()}`;
    const approval = createApproval({
      conversationId,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Leak",
      channel: "phone",
      facts: [],
    });
    const decided = decideApproval(approval.id, "approved")!;
    const actionId = decided.action!.id;

    const response = await actionsPost(
      new NextRequest("http://test/api/actions", {
        method: "POST",
        body: JSON.stringify({
          actionId,
          update: "Cancelled by operator",
          status: "cancelled",
        }),
      }),
    );

    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      action: { status: string; update: string };
      guestNotified: boolean;
    };
    assert.equal(body.action.status, "cancelled");
    assert.equal(body.action.update, "Cancelled by operator");
    assert.equal(body.guestNotified, false);
    assert.equal(getAgentState(conversationId).needsAttention, false);
  });

  it("keeps needsAttention true when an unacknowledged handover remains after withdrawal", async () => {
    const context = ctx();
    recordHandover({
      conversationId: context.conversationId,
      reason: "Water near electrical socket",
      urgency: "urgent",
    });
    const pending = createApproval({
      conversationId: context.conversationId,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Leak",
      channel: "phone",
      facts: [],
    });

    const cancelTool = TOOLS_BY_NAME.get("cancel_job")!;
    await cancelTool.execute(
      { targetId: pending.id, reason: "Guest stopped the water" },
      context,
    );

    assert.equal(findApproval(pending.id)?.status, "withdrawn");
    assert.equal(
      getAgentState(context.conversationId).needsAttention,
      true,
      "unacknowledged handover must keep needsAttention set",
    );
  });
});
