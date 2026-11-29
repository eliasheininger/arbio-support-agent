import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, before, beforeEach, describe, it } from "node:test";

import { NextRequest } from "next/server";

import { POST as decide } from "@/app/api/approvals/route";
import { POST as complete } from "@/app/api/actions/route";
import { createApproval, decideApproval, findApproval } from "@/lib/agent/state";
import { reservations } from "@/lib/arbio/data";
import { findReservationsByPhone } from "@/lib/arbio/queries";
import { config, proxy } from "@/proxy";

before(() => {
  delete process.env.DATABASE_URL;
});

const env = process.env as Record<string, string | undefined>;

describe("operator authentication", () => {
  const saved = { ...env };
  beforeEach(() => {
    env.DASHBOARD_PASSWORD = "correct horse";
    delete env.DASHBOARD_USERNAME;
  });
  afterEach(() => {
    for (const key of ["NODE_ENV", "DASHBOARD_PASSWORD", "DASHBOARD_USERNAME"]) {
      if (saved[key] === undefined) delete env[key];
      else env[key] = saved[key];
    }
  });

  const status = (authorization?: string, path = "/api/conversations") =>
    proxy(
      new NextRequest(`http://test${path}`, {
        headers: authorization ? { authorization } : {},
      }),
    ).status;
  const basic = (pair: string) =>
    `Basic ${Buffer.from(pair).toString("base64")}`;

  it("turns away a request with no, wrong or malformed credentials", () => {
    for (const header of [
      undefined,
      basic("arbio:wrong"),
      basic("wrong:correct horse"),
      basic("correct horse"),
      "Bearer wrong",
      "Bearer",
      "Basic",
      "Digest correct horse",
    ])
      assert.equal(status(header), 401, String(header));
    assert.equal(status(undefined, "/"), 401);
  });

  it("lets in the right ones", () => {
    assert.equal(status(basic("arbio:correct horse")), 200);
    env.DASHBOARD_PASSWORD = "token";
    assert.equal(status("Bearer token"), 200);
  });

  it("fails closed in production without a password, and is open in dev", () => {
    delete env.DASHBOARD_PASSWORD;
    env.NODE_ENV = "production";
    assert.equal(status(), 503);
    env.NODE_ENV = "development";
    assert.equal(status(), 200);
  });

  it("covers every page and route but the signed webhooks", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    for (const path of [
      "/",
      "/simulator",
      "/api/conversations",
      "/api/approvals",
      "/api/actions",
      "/api/case",
      "/api/events",
      "/api/dev/tools",
      "/api/whatsapp/send",
      "/api/whatsapp/webhooks",
    ])
      assert.ok(matcher.test(path), path);
    for (const path of ["/api/whatsapp/webhook", "/api/whatsapp/vonage"])
      assert.ok(!matcher.test(path), path);
  });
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
