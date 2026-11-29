/**
 * A guest who writes again after a long silence: the case goes to Need
 * Attention with a question for a person — close the ticket, or keep it
 * open. Measured from the message before, whoever sent it.
 */

// Never the shared database, and no model: only the question is under test.
delete process.env.DATABASE_URL;
process.env.AGENT_AUTOREPLY = "off";

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { handleInboundMessage } from "@/lib/agent/inbound";
import {
  clearAgentState,
  createApproval,
  dismissCloseSuggestion,
  getAgentState,
} from "@/lib/agent/state";
import { getConversation, recordInbound, reset } from "@/lib/conversations/store";

afterEach(async () => {
  await reset();
  clearAgentState();
  delete process.env.RESUME_QUESTION_AFTER_HOURS;
});

let counter = 0;
const HOUR = 3_600_000;

async function say(waId: string, text: string, at: Date) {
  counter += 1;
  const result = await recordInbound({
    waId,
    providerMessageId: `wamid.returning.${counter}`,
    kind: "text",
    text,
    createdAt: at.toISOString(),
  });
  assert.equal(result.status, "recorded");
  const conversation = (await getConversation(result.conversation.id))!;
  const message = conversation.messages.at(-1)!;
  await handleInboundMessage(message, conversation);
  return conversation.id;
}

describe("a guest back after a long silence", () => {
  const start = new Date("2026-11-20T10:00:00Z");

  it("asks a person whether the earlier case is finished", async () => {
    const id = await say("4915559100001", "The fridge is warm", start);
    assert.equal(getAgentState(id).closeSuggestion, undefined);

    await say("4915559100001", "Hi again!", new Date(start.getTime() + 3 * 24 * HOUR));
    const state = getAgentState(id);
    assert.equal(state.closeSuggestion?.kind, "returning");
    assert.match(state.closeSuggestion?.reason ?? "", /3 days/);
    assert.equal(state.needsAttention, true);
    assert.match(state.attentionReason ?? "", /wrote again after 3 days/);
  });

  it("does not ask when the guest simply took a while to reply", async () => {
    const id = await say("4915559100002", "The fridge is warm", start);
    await say("4915559100002", "Still warm", new Date(start.getTime() + 5 * HOUR));
    assert.equal(getAgentState(id).closeSuggestion, undefined);
    assert.equal(getAgentState(id).needsAttention, false);
  });

  it("follows RESUME_QUESTION_AFTER_HOURS", async () => {
    process.env.RESUME_QUESTION_AFTER_HOURS = "2";
    const id = await say("4915559100003", "The fridge is warm", start);
    await say("4915559100003", "Still warm", new Date(start.getTime() + 5 * HOUR));
    assert.equal(getAgentState(id).closeSuggestion?.kind, "returning");
  });

  it("only flags, without the close question, when work is still open", async () => {
    const id = await say("4915559100004", "The fridge is warm", start);
    createApproval({
      conversationId: id,
      action: "dispatch_vendor",
      subject: "Technician",
      title: "Someone needs to call a technician",
      rationale: "Fridge warm",
      facts: [],
    });
    await say("4915559100004", "Any news?", new Date(start.getTime() + 2 * 24 * HOUR));
    const state = getAgentState(id);
    assert.equal(state.closeSuggestion, undefined);
    assert.equal(state.needsAttention, true);
    assert.match(state.attentionReason ?? "", /wrote again after 2 days/);
  });

  it("keeps the flag up until a person answers the question", async () => {
    const id = await say("4915559100005", "The fridge is warm", start);
    await say("4915559100005", "Hello?", new Date(start.getTime() + 30 * HOUR));
    assert.equal(getAgentState(id).needsAttention, true);
    dismissCloseSuggestion(id);
    assert.equal(getAgentState(id).needsAttention, false);
  });
});
