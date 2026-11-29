/**
 * Background conversation titler: cheap pre-filter, semantic LLM gate,
 * validation, locking, and dashboard fallback.
 */

// Never the shared database, whatever the shell has exported.
delete process.env.DATABASE_URL;

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { StructuredCall } from "@/lib/agent/gemini";
import {
  clearAgentState,
  clearConversationTitle,
  deleteAgentState,
  getAgentState,
  startToolStep,
} from "@/lib/agent/state";
import {
  hasEnoughSignal,
  maybeTitleConversation,
  sanitizeTitle,
} from "@/lib/agent/titler";
import {
  deleteConversation,
  getConversation,
  recordInbound,
} from "@/lib/conversations/store";
import { toDashboardConversation } from "@/lib/conversations/to-dashboard";

let counter = 0;
const newGuest = () => `49151000${(counter += 1)}`;

async function guestSays(
  waId: string,
  text: string,
  profileName?: string,
): Promise<string> {
  counter += 1;
  const result = await recordInbound({
    waId,
    profileName,
    providerMessageId: `wamid.titler.${counter}`,
    kind: "text",
    text,
    createdAt: new Date().toISOString(),
  });
  assert.equal(result.status, "recorded");
  return result.conversation.id;
}

function stubModel(...answers: (object | string | Error)[]) {
  const calls: StructuredCall[] = [];
  const callModel = async (call: StructuredCall): Promise<string> => {
    calls.push({ ...call, messages: [...call.messages] });
    const answer = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (answer instanceof Error) throw answer;
    return typeof answer === "string" ? answer : JSON.stringify(answer);
  };
  return { calls, callModel };
}

afterEach(() => {
  clearAgentState();
  delete process.env.AUTO_TITLE_MODE;
});

describe("hasEnoughSignal", () => {
  it("skips pure greetings without spending a model call", async () => {
    const waId = newGuest();
    const id = await guestSays(waId, "Hi there!", "Lena Meyer");
    const conv = (await getConversation(id))!;
    assert.equal(hasEnoughSignal(conv, getAgentState(id)), false);
  });

  it("passes short concrete issues immediately", async () => {
    const waId = newGuest();
    const id = await guestSays(waId, "Heater broken", "Lena Meyer");
    const conv = (await getConversation(id))!;
    assert.equal(hasEnoughSignal(conv, getAgentState(id)), true);
  });

  it("passes photo-only messages with zero text", async () => {
    const waId = newGuest();
    counter += 1;
    const result = await recordInbound({
      waId,
      profileName: "Lena Meyer",
      providerMessageId: `wamid.titler.img.${counter}`,
      kind: "media",
      media: { providerId: "media-1", mimeType: "image/jpeg" },
      createdAt: new Date().toISOString(),
    });
    assert.equal(result.status, "recorded");
    const conv = (await getConversation(result.conversation.id))!;
    assert.equal(hasEnoughSignal(conv, getAgentState(conv.id)), true);
  });

  it("passes when a playbook has already been loaded", async () => {
    const waId = newGuest();
    const id = await guestSays(waId, "Hi");
    startToolStep(id, {
      tool: "load_playbook",
      runningTitle: "Loading playbook",
      doneTitle: "Loaded lockout playbook",
    });
    const conv = (await getConversation(id))!;
    assert.equal(hasEnoughSignal(conv, getAgentState(id)), true);
  });
});

describe("sanitizeTitle", () => {
  it("cleans quotes, markdown prefixes, and trailing punctuation", () => {
    assert.equal(
      sanitizeTitle('  - "Broken bedroom heater."  '),
      "Broken bedroom heater",
    );
  });

  it("rejects titles with emails, phone numbers, internal IDs, or too many words", () => {
    assert.equal(sanitizeTitle("Email lena@example.com about keys"), undefined);
    assert.equal(sanitizeTitle("Call +49 151 23456789 urgently"), undefined);
    assert.equal(sanitizeTitle("Issue in unt-abc1234"), undefined);
    assert.equal(
      sanitizeTitle("One two three four five six seven eight nine"),
      undefined,
    );
    assert.equal(sanitizeTitle("Hi"), undefined);
  });
});

describe("maybeTitleConversation", () => {
  it("keeps the guest name while the model says context is not ready, then titles and locks", async () => {
    const waId = newGuest();
    const id = await guestSays(
      waId,
      "Hi! Hope you are well, I have a quick question for you",
      "Lena Meyer",
    );

    const m = stubModel(
      { ready: false, title: "" },
      { ready: true, title: "Broken bedroom heater" },
    );

    const first = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(first.status, "not_ready");
    assert.equal(m.calls.length, 1);

    const beforeTitle = toDashboardConversation({
      ...(await getConversation(id))!,
      agent: getAgentState(id),
    });
    assert.equal(beforeTitle.title, "Lena Meyer");

    await guestSays(waId, "The heater in the bedroom stopped working", "Lena Meyer");

    const second = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(second.status, "titled");
    assert.equal(second.title, "Broken bedroom heater");
    assert.equal(m.calls.length, 2);

    const afterTitle = toDashboardConversation({
      ...(await getConversation(id))!,
      agent: getAgentState(id),
    });
    assert.equal(afterTitle.title, "Broken bedroom heater");

    // Locked once set: another call does not invoke the model again.
    const third = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(third.status, "skipped");
    assert.equal(third.title, "Broken bedroom heater");
    assert.equal(m.calls.length, 2);

    // Clearing the title allows re-titling on a fresh case.
    clearConversationTitle(id);
    const fourth = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(fourth.status, "titled");
    assert.equal(m.calls.length, 3);
  });

  it("does not write a title for a chat deleted while the model was answering", async () => {
    const waId = newGuest();
    const id = await guestSays(waId, "The heater in the bedroom stopped working");

    const callModel = async (): Promise<string> => {
      await deleteConversation(id);
      await deleteAgentState(id);
      return JSON.stringify({ ready: true, title: "Broken bedroom heater" });
    };

    const outcome = await maybeTitleConversation(id, { callModel });
    assert.equal(outcome.status, "skipped");
    assert.equal(await getConversation(id), undefined);
    assert.equal(getAgentState(id).title, undefined);
  });

  it("respects AUTO_TITLE_MODE=off and never throws on model failure", async () => {
    const waId = newGuest();
    const id = await guestSays(waId, "The sink is leaking badly");

    process.env.AUTO_TITLE_MODE = "off";
    const m = stubModel(new Error("network down"));
    const off = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(off.status, "skipped");
    assert.equal(m.calls.length, 0);

    delete process.env.AUTO_TITLE_MODE;
    const err = await maybeTitleConversation(id, { callModel: m.callModel });
    assert.equal(err.status, "error");
    assert.equal(getAgentState(id).title, undefined);
  });
});
