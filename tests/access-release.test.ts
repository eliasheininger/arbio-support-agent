import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "node:test";

import { POST } from "@/app/api/approvals/route";
import { createApproval, getAgentState } from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { resolveAccessRelease } from "@/lib/arbio/access-release";
import { findReservationsByPhone } from "@/lib/arbio/queries";
import { getConversation, recordInbound } from "@/lib/conversations/store";

const DANIEL = "2340007893990"; // Lindenhof Studio 11, arriving today
const HENRIK = "450005347949"; // Kanalblick 1.2, staying
const CHLOE = "33639988393"; // Stadtbahn Studio, staying

before(() => {
  delete process.env.DATABASE_URL;
  process.env.WHATSAPP_MODE = "mock";
});

/** The whole path: the agent proposes, an operator approves. */
async function approve(waId: string, what: string) {
  const inbound = await recordInbound({
    waId,
    providerMessageId: randomUUID(),
    kind: "text",
    text: "I cannot get in",
    createdAt: new Date().toISOString(),
  });
  assert.equal(inbound.status, "recorded");
  if (inbound.status !== "recorded") throw new Error("not recorded");
  const { id } = inbound.conversation;

  const booking = findReservationsByPhone(waId)[0];
  const proposed = await TOOLS_BY_NAME.get("request_access_code")!.execute(
    { what, reason: "locked out" },
    {
      conversationId: id,
      waId,
      unitId: booking?.unitId,
      reservationId: booking?.reservationId,
    },
  );
  assert.equal(proposed.kind, "needs_approval");
  if (proposed.kind !== "needs_approval") throw new Error("not gated");
  const approval = createApproval({ conversationId: id, ...proposed.proposal });

  const request = new Request("http://test/api/approvals", {
    method: "POST",
    body: JSON.stringify({ approvalId: approval.id, decision: "approved" }),
  });
  const response = await POST(request as Parameters<typeof POST>[0]);
  assert.equal(response.status, 200);

  const messages = (await getConversation(id))?.messages ?? [];
  return {
    state: getAgentState(id),
    action: getAgentState(id).actions.at(-1)!,
    said: messages
      .filter((message) => message.direction === "outbound")
      .map((message) => message.text ?? ""),
  };
}

describe("an approved access request", () => {
  it("sends the code of this stay from the lock system", async () => {
    const { action, said } = await approve(DANIEL, "door_code");
    assert.equal(action.status, "done");
    assert.match(said.at(-1)!, /^Your code is \d{4,8}\./);
  });

  it("sends the shared building code where there is no code per stay", async () => {
    const { action, said } = await approve(HENRIK, "door_code");
    assert.equal(action.status, "done");
    assert.match(said.at(-1)!, /building door code is 4471/);
  });

  it("repeats the key box code from the guest's own check-in message", async () => {
    const { action, said } = await approve(HENRIK, "key_box_code");
    assert.equal(action.status, "done");
    assert.match(said.at(-1)!, /box 1\.2, code 8852/);
  });

  it("repeats the locker pickup code of this guest, not another's", async () => {
    const { said } = await approve(CHLOE, "key_box_code");
    assert.match(said.at(-1)!, /pickup code 95881/);
  });

  it("sends the current Wi-Fi password, not the one in an old article", async () => {
    const { said } = await approve(HENRIK, "wifi_password");
    assert.match(said.at(-1)!, /KB12-5G/);
    assert.doesNotMatch(said.at(-1)!, /Neukoelln2020/);
  });
});

describe("an approved access request with no confirmed code", () => {
  it("stays on a person's desk and tells the guest so", async () => {
    const { action, state, said } = await approve(DANIEL, "key_box_code");
    assert.equal(action.status, "in_progress");
    assert.equal(action.executor, "human");
    assert.equal(action.label, "Send the key box code");
    assert.equal(state.needsAttention, true);
    assert.match(said.at(-1)!, /colleague is looking up the key box code/);
  });

  it("never sends a code the notes disagree about, but shows both", async () => {
    const { action, said } = await approve(DANIEL, "key_box_code");
    assert.doesNotMatch(said.join("\n"), /1937|2580/);
    assert.match(action.update ?? "", /2580/);
    assert.match(action.update ?? "", /1937/);
  });

  it("does not release anything to a number with no booking", async () => {
    const { action, state, said } = await approve("999999999999", "wifi_password");
    assert.equal(action.executor, "human");
    assert.equal(state.needsAttention, true);
    assert.doesNotMatch(said.join("\n"), /send/i, "promised to a stranger");
  });

  it("does not release anything for a stay that has ended", () => {
    const past = findReservationsByPhone(HENRIK)[0];
    for (const subject of ["door code", "key box code", "wifi password"]) {
      const release = resolveAccessRelease(subject, {
        ...past,
        stayStatus: "past",
      });
      assert.equal(release.kind, "person", subject);
    }
  });
});
