import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import { runAgentTurn } from "@/lib/agent/run";
import {
  finishToolStep,
  getAgentState,
  startToolStep,
} from "@/lib/agent/state";
import type { Conversation } from "@/lib/conversations/types";

const step = {
  tool: "get_apartment",
  runningTitle: "Checking",
  doneTitle: "Checked",
};

describe("stored tool steps", () => {
  it("settles a step whose process died, and leaves a live one running", () => {
    const id = randomUUID();
    const dead = startToolStep(id, step);
    const live = startToolStep(id, step);
    dead.startedAt = new Date(Date.now() - 10 * 60_000).toISOString();

    const steps = getAgentState(id).steps;
    assert.equal(steps.find((s) => s.id === dead.id)?.status, "error");
    assert.equal(steps.find((s) => s.id === live.id)?.status, "running");
  });

  it("keeps every step of a long case", () => {
    const id = randomUUID();
    for (let i = 0; i < 120; i += 1) {
      finishToolStep(id, startToolStep(id, step).id, {});
    }
    assert.equal(getAgentState(id).steps.length, 120);
  });
});

/** Drives the real loop; only the network call to Gemini is replaced. */
describe("a turn of the agent", () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.GEMINI_API_KEY;
  let replies: unknown[] = [];
  let sent: string[] = [];

  before(() => {
    process.env.GEMINI_API_KEY = "test";
    globalThis.fetch = async (_url, init) => {
      sent.push(String(init?.body));
      const parts = replies.shift() ?? [{ text: "ok" }];
      return Response.json({
        candidates: [{ content: { role: "model", parts } }],
      });
    };
  });
  beforeEach(() => {
    sent = [];
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = realKey;
  });

  const conversation = (waId: string): Conversation => {
    const id = randomUUID();
    const now = new Date().toISOString();
    return {
      id,
      waId,
      messages: [
        {
          id: randomUUID(),
          conversationId: id,
          direction: "inbound",
          author: "tenant",
          kind: "text",
          text: "Hi",
          status: "delivered",
          createdAt: now,
        },
      ],
      createdAt: now,
    } as unknown as Conversation;
  };

  it("records a call to a tool that does not exist", async () => {
    const guest = conversation("2340007893990");
    replies = [
      [{ functionCall: { name: "open_every_door", args: {} } }],
      [{ text: "Sorry about that." }],
    ];
    await runAgentTurn(guest);
    const [recorded] = getAgentState(guest.id).steps;
    assert.equal(recorded.tool, "open_every_door");
    assert.equal(recorded.status, "error");
  });

  it("scopes knowledge to the guest's flat before find_booking is called", async () => {
    replies = [
      [
        {
          functionCall: {
            name: "search_knowledge",
            args: { query: "key box garage heating router" },
          },
        },
      ],
      [{ text: "Here you go." }],
    ];
    await runAgentTurn(conversation("2340007893990")); // Lindenhof Studio 11
    const told = sent.at(-1) ?? "";
    assert.match(told, /Lindenhof/);
    assert.doesNotMatch(told, /Kanalblick: garage|Kanalblick 1\.2 internet/);
  });
});
