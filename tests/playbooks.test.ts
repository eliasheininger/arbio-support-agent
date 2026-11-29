import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import { BUILT_IN_PLAYBOOKS, loadPlaybook } from "@/lib/agent/playbooks";
import { createApproval, decideApproval } from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { findReservationsByPhone } from "@/lib/arbio/queries";
import { reservations } from "@/lib/arbio/data";

/** Fields of tool results the playbooks refer to by name. */
const RESULT_FIELDS = new Set(["needsCheck", "bookedVia", "maxPetsAllowed"]);

interface Param {
  enum?: string[];
}

function paramsOf(tool: string): Record<string, Param> {
  return TOOLS_BY_NAME.get(tool)!.parameters.properties as Record<string, Param>;
}

describe("built-in playbooks only ask for what the tools can do", () => {
  for (const { id } of BUILT_IN_PLAYBOOKS) {
    it(id, () => {
      const text = loadPlaybook(id);
      assert.ok(text);
      const ids = new Set(BUILT_IN_PLAYBOOKS.map((entry) => entry.id));
      let tool: string | undefined;

      for (const [, code] of text.matchAll(/`([^`]+)`/g)) {
        const argument = /^(\w+): "([^"]+)"$/.exec(code);
        if (argument) {
          assert.ok(tool, `\`${code}\` follows no tool`);
          const param = paramsOf(tool)[argument[1]];
          assert.ok(param, `${tool} has no argument ${argument[1]}`);
          assert.ok(
            param.enum?.includes(argument[2]),
            `${tool} does not accept ${code}`,
          );
        } else if (/^[a-z]+(_[a-z]+)+$/.test(code)) {
          assert.ok(TOOLS_BY_NAME.has(code), `no tool called ${code}`);
          tool = code;
        } else if (/^[a-z]+(-[a-z]+)+$/.test(code)) {
          assert.ok(ids.has(code), `no playbook called ${code}`);
        } else if (/^[a-z]+[A-Z]/.test(code)) {
          assert.ok(
            RESULT_FIELDS.has(code) || (tool && code in paramsOf(tool)),
            `nothing is called ${code}`,
          );
        }
      }
    });
  }
});

describe("what the playbooks rely on", () => {
  const context = () => ({
    conversationId: `test-${randomUUID()}`,
    waId: "4915100000000",
  });

  it("compensation without an amount goes to a person, whatever the limit", async () => {
    const before = process.env.COMPENSATION_AUTO_LIMIT_EUR;
    process.env.COMPENSATION_AUTO_LIMIT_EUR = "50";
    try {
      const outcome = await TOOLS_BY_NAME.get("offer_compensation")!.execute(
        { reason: "No wifi for two days", form: "goodwill" },
        context(),
      );
      assert.equal(outcome.kind, "needs_approval");
    } finally {
      if (before === undefined) delete process.env.COMPENSATION_AUTO_LIMIT_EUR;
      else process.env.COMPENSATION_AUTO_LIMIT_EUR = before;
    }
  });

  it("get_case_requests shows what was declined", async () => {
    const ctx = context();
    const approval = createApproval({
      conversationId: ctx.conversationId,
      action: "offer_move",
      subject: "another apartment",
      title: "Agent wants to move the guest",
      rationale: "No heating",
      facts: [],
    });
    decideApproval(approval.id, "declined");

    const outcome = await TOOLS_BY_NAME.get("get_case_requests")!.execute({}, ctx);
    assert.equal(outcome.kind, "result");
    const { pendingApprovals, declinedApprovals } = outcome.output as {
      pendingApprovals: unknown[];
      declinedApprovals: { id: string }[];
    };
    assert.deepEqual(pendingApprovals, []);
    assert.deepEqual(declinedApprovals.map((a) => a.id), [approval.id]);
  });

  it("find_booking says where the stay was booked", () => {
    const raw = reservations().find((r) => r.guest?.phone && r.channelName)!;
    const views = findReservationsByPhone(raw.guest!.phone!);
    const view = views.find((v) => v.reservationId === raw.resourceId);
    assert.equal(view?.bookedVia, raw.channelName);
  });
});
