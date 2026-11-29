/**
 * Requests across turns: what the agent is told is already on the case, a
 * repeat request recognised once the first was approved, withdrawing what the
 * guest no longer needs, and urgency carried to the operator.
 */

delete process.env.DATABASE_URL;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  caseRecordFor,
  clearAgentState,
  createApproval,
  decideApproval,
  findOpenRequest,
  getAgentState,
  withdrawApproval,
} from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";

afterEach(() => clearAgentState());

const plumber = (conversationId: string, urgent = false) =>
  createApproval({
    conversationId,
    action: "dispatch_vendor",
    subject: "Plumber",
    title: "Someone needs to call a plumber",
    rationale: "Leak under the sink",
    channel: "phone",
    facts: [],
    urgent,
  });

describe("findOpenRequest", () => {
  it("still sees a request once it is approved and being carried out", () => {
    const approval = plumber("c-approved");
    assert.equal(findOpenRequest("c-approved", "dispatch_vendor", "plumber")?.kind, "pending");
    decideApproval(approval.id, "approved");
    // The pending-only check in createApproval would let a second card through
    // here; this is what stops the second call to the same plumber.
    assert.equal(findOpenRequest("c-approved", "dispatch_vendor", "Plumber")?.kind, "in_progress");
    assert.equal(findOpenRequest("c-approved", "dispatch_vendor", "Electrician"), undefined);
  });
});

describe("withdrawApproval", () => {
  it("takes back a pending request and clears the attention it raised", () => {
    const approval = plumber("c-withdraw");
    assert.equal(getAgentState("c-withdraw").needsAttention, true);
    const withdrawn = withdrawApproval("c-withdraw", approval.id, "Leak stopped");
    assert.equal(withdrawn?.status, "withdrawn");
    assert.equal(getAgentState("c-withdraw").needsAttention, false);
    assert.equal(withdrawApproval("c-withdraw", approval.id, "again"), undefined);
  });

  it("puts approved work on a person's desk instead of pretending to stop it", async () => {
    const approval = plumber("c-running");
    const decided = decideApproval(approval.id, "approved")!;
    const tool = TOOLS_BY_NAME.get("withdraw_request")!;
    const outcome = await tool.execute(
      { id: decided.action!.id, reason: "Leak stopped" },
      { conversationId: "c-running", waId: "4915559200001" },
    );
    assert.equal(outcome.kind, "result");
    assert.equal((outcome as { output: { status: string } }).output.status, "person_asked_to_stop");
    const state = getAgentState("c-running");
    assert.equal(state.needsAttention, true);
    assert.match(state.attentionReason ?? "", /Stop "Call the plumber"/);
  });
});

describe("caseRecordFor", () => {
  it("lists requests and work with the ids withdraw_request takes", () => {
    assert.equal(caseRecordFor("c-empty"), undefined);
    const approval = plumber("c-record", true);
    const record = caseRecordFor("c-record")!;
    assert.match(record, new RegExp(`Request ${approval.id}: dispatch_vendor \\(Plumber\\) — waiting for a person to decide, urgent`));
    const decided = decideApproval(approval.id, "approved")!;
    assert.match(caseRecordFor("c-record")!, new RegExp(`Action ${decided.action!.id}: Call the plumber — a person is doing this now`));
  });
});

describe("urgent approvals", () => {
  it("say so in the attention reason", () => {
    plumber("c-urgent", true);
    assert.match(getAgentState("c-urgent").attentionReason ?? "", /^Urgent: /);
  });
});
