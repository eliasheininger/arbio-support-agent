import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, before, describe, it } from "node:test";

import { NextRequest } from "next/server";

import { DELETE } from "@/app/api/conversations/[id]/route";
import {
  clearActivity,
  recentActivity,
  record as recordActivity,
} from "@/lib/agent/activity";
import {
  clearAgentState,
  createApproval,
  getAgentState,
  setConversationTitle,
  setMode,
} from "@/lib/agent/state";
import {
  getConversation,
  getConversationByWaId,
  listConversations,
  recordInbound,
  recordOutbound,
  reset,
} from "@/lib/conversations/store";
import { config } from "@/proxy";

before(() => {
  delete process.env.DATABASE_URL;
});

afterEach(async () => {
  await reset();
  clearAgentState();
  clearActivity();
});

function callDelete(id: string) {
  return DELETE(
    new NextRequest(`http://test/api/conversations/${id}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id }) },
  );
}

describe("DELETE /api/conversations/[id]", () => {
  it("deletes the conversation, its agent state, and its activity entries", async () => {
    const waId = "4915199990001";
    const inbound = await recordInbound({
      waId,
      profileName: "Lena Fischer",
      providerMessageId: `wamid.${randomUUID()}`,
      kind: "text",
      text: "The heater is broken",
      createdAt: new Date().toISOString(),
    });
    assert.equal(inbound.status, "recorded");
    const conversationId = inbound.conversation.id;

    await recordOutbound({
      waId,
      author: "agent",
      text: "Let me look into that.",
    });

    setMode(conversationId, "manual");
    setConversationTitle(conversationId, "Broken bedroom heater");
    createApproval({
      conversationId,
      action: "dispatch_vendor",
      subject: "heating engineer",
      title: "Dispatch heating engineer",
      rationale: "Heater not working",
      facts: [],
    });
    recordActivity({
      type: "turn",
      turnId: "t-1",
      conversationId,
      waId,
      name: "reply",
      summary: "Replied to guest",
    });

    // Keep an unrelated conversation to verify deletion is scoped.
    const other = await recordInbound({
      waId: "4915199990002",
      profileName: "Tomasz Lange",
      providerMessageId: `wamid.${randomUUID()}`,
      kind: "text",
      text: "Need wifi password",
      createdAt: new Date().toISOString(),
    });
    assert.equal(other.status, "recorded");
    recordActivity({
      type: "turn",
      turnId: "t-2",
      conversationId: other.conversation.id,
      waId: other.conversation.waId,
      name: "reply",
      summary: "Sent wifi info",
    });

    const response = await callDelete(conversationId);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, id: conversationId });

    // Conversation is gone from store, while the other remains.
    assert.equal(await getConversation(conversationId), undefined);
    assert.equal(await getConversationByWaId(waId), undefined);
    const remaining = await listConversations();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].id, other.conversation.id);

    // Agent state is reset to empty defaults.
    const state = getAgentState(conversationId);
    assert.equal(state.mode, "auto");
    assert.equal(state.title, undefined);
    assert.deepEqual(state.approvals, []);

    // Activity entries for the deleted conversation are cleared, others kept.
    const entries = recentActivity();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].conversationId, other.conversation.id);
  });

  it("starts a fresh conversation if the same tenant writes again after deletion", async () => {
    const waId = "4915199990003";
    const first = await recordInbound({
      waId,
      providerMessageId: `wamid.${randomUUID()}`,
      kind: "text",
      text: "First chat",
      createdAt: new Date().toISOString(),
    });
    assert.equal(first.status, "recorded");

    const del = await callDelete(first.conversation.id);
    assert.equal(del.status, 200);

    const second = await recordInbound({
      waId,
      providerMessageId: `wamid.${randomUUID()}`,
      kind: "text",
      text: "Brand new chat",
      createdAt: new Date().toISOString(),
    });
    assert.equal(second.status, "recorded");
    assert.notEqual(second.conversation.id, first.conversation.id);
    assert.equal(second.conversation.messages.length, 1);
    assert.equal(second.conversation.messages[0].text, "Brand new chat");
  });

  it("returns 404 for a nonexistent or already-deleted conversation", async () => {
    const missing = await callDelete(randomUUID());
    assert.equal(missing.status, 404);
  });

  it("is covered by the operator authentication proxy matcher", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    assert.ok(matcher.test(`/api/conversations/${randomUUID()}`));
  });
});
