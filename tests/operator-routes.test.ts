import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "node:test";

import { NextRequest } from "next/server";

import { POST as decide } from "@/app/api/approvals/route";
import { POST as complete } from "@/app/api/actions/route";
import { createApproval, decideApproval, findApproval } from "@/lib/agent/state";
import { reservations } from "@/lib/arbio/data";
import { findReservationsByPhone } from "@/lib/arbio/queries";

before(() => {
  delete process.env.DATABASE_URL;
});


describe("decisions and outcomes are never assumed", () => {
  const post = (handler: typeof decide, body: unknown) =>
    handler(
      new NextRequest("http://test/api", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    );
  const pending = () =>
    createApproval({
      conversationId: randomUUID(),
      action: "offer_move",
      subject: "another apartment",
      title: "Agent wants to move the guest",
      rationale: "",
      facts: [],
    });

  for (const decision of [undefined, null, "", "yes", "Approved", true]) {
    it(`decision ${JSON.stringify(decision)} decides nothing`, async () => {
      const approval = pending();
      const response = await post(decide, { approvalId: approval.id, decision });
      assert.equal(response.status, 400);
      assert.equal(findApproval(approval.id)?.status, "pending");
    });
  }

  for (const status of [null, "", "finished", "in_progress", true]) {
    it(`status ${JSON.stringify(status)} completes nothing`, async () => {
      const decided = decideApproval(pending().id, "approved");
      const response = await post(complete, {
        actionId: decided!.action!.id,
        update: "Arranged",
        status,
      });
      assert.equal(response.status, 400);
      assert.equal(decided!.action!.status, "in_progress");
    });
  }
});

describe("a guest is the whole phone number", () => {
  const phone = "+33 6 39 98 83 93";
  const digits = phone.replace(/\D/g, "");

  it("matches however it is formatted", () => {
    for (const form of [phone, digits, `00${digits}`, `+${digits}`])
      assert.ok(findReservationsByPhone(form).length > 0, form);
  });

  it("does not match part of one, or a longer one", () => {
    for (const form of [digits.slice(-6), digits.slice(2), `9${digits}`, `${digits}1`, ""])
      assert.deepEqual(findReservationsByPhone(form), [], form);
  });

  it("finds every guest in the dataset by their own number", () => {
    for (const r of reservations()) {
      const found = findReservationsByPhone(r.guest?.phone ?? "");
      assert.ok(found.some((view) => view.reservationId === r.resourceId));
    }
  });
});
