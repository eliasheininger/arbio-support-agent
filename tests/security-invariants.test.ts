import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import {
  closeCase,
  createApproval,
  decideApproval,
  completeAction,
  getAgentState,
  getMode,
} from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import type { ToolContext } from "@/lib/agent/tools/types";
import {
  knowledge,
  people,
  smartLocks,
  units,
} from "@/lib/arbio/data";
import {
  checkAvailability,
  findPeople,
  getPersonContact,
  getUnit,
  searchKnowledge,
  searchOpsEmails,
} from "@/lib/arbio/queries";

describe("Security invariant 1: no secrets in LLM read views", () => {
  it("getUnit never exposes Wi-Fi passwords, door codes, or key box codes", () => {
    const allAccessCodes = smartLocks()
      .accessCodes.map((c) => c.code)
      .filter((code): code is string => Boolean(code && code.length >= 4));

    for (const rawUnit of units()) {
      const view = getUnit(rawUnit.resourceId);
      assert.ok(view, `expected UnitView for ${rawUnit.resourceId}`);
      const serialized = JSON.stringify(view);

      const wifiPassword = rawUnit.profile?.wifiDetails?.password;
      if (wifiPassword) {
        assert.ok(
          !serialized.includes(wifiPassword),
          `UnitView for ${rawUnit.resourceId} leaked Wi-Fi password`,
        );
      }

      for (const step of rawUnit.accessInfo?.checkInSteps ?? []) {
        const defaultCode = step.lock?.defaultCode;
        if (defaultCode && defaultCode.length >= 4) {
          assert.ok(
            !serialized.includes(defaultCode),
            `UnitView for ${rawUnit.resourceId} leaked default lock/keybox code`,
          );
        }
      }

      for (const code of allAccessCodes) {
        assert.ok(
          !serialized.includes(code),
          `UnitView for ${rawUnit.resourceId} leaked reservation access code`,
        );
      }
    }
  });

  it("findPeople redacts raw phone numbers and emails while getPersonContact resolves server-side", () => {
    const results = findPeople("Kowalczyk", 5);
    assert.ok(results.length > 0, "expected Haustechnik Kowalczyk match");

    const serialized = JSON.stringify(results);
    assert.ok(!serialized.includes("@"), "findPeople leaked an email address");

    const rawPerson = people().find((p) =>
      p.name?.toLowerCase().includes("kowalczyk"),
    );
    const contacts = (rawPerson?.contacts ?? []) as {
      type?: string;
      value?: string;
    }[];
    for (const contact of contacts) {
      if (contact.value) {
        assert.ok(
          !serialized.includes(contact.value),
          `findPeople leaked raw contact ${contact.type}`,
        );
      }
    }

    const phone = getPersonContact("Kowalczyk", "phone");
    assert.ok(phone, "server-side getPersonContact should resolve vendor phone");
  });

  it("searchOpsEmails redacts door codes and email addresses while keeping notices", () => {
    const codeEmails = searchOpsEmails("Türcode", {
      unitId: "unt-467bd4d4d64f", // Kanalblick 1.2
    });
    assert.ok(codeEmails.length > 0, "expected door-code notice email");
    const serialized = JSON.stringify(codeEmails);
    assert.ok(!serialized.includes("8124"), "ops email leaked door code 8124#");
    assert.ok(!serialized.includes("@"), "ops email leaked email address");
    assert.ok(
      serialized.includes("REDACTED"),
      "expected explicit redaction marker for stripped door code",
    );

    const heatingEmails = searchOpsEmails(undefined, {
      unitId: "unt-6afae923ccc8",
    });
    assert.ok(
      heatingEmails.some((e) => e.subject?.includes("Heizung")),
      "expected Lindenhof heating maintenance notice for front-building unit",
    );
  });
});

describe("Security invariant 2: cross-apartment isolation (authorizedUnitId)", () => {
  const unitTools = [
    "get_apartment",
    "get_building",
    "get_scheduled_work",
    "get_lock_status",
  ];

  it("blocks reading another apartment's unitId", async () => {
    const context: ToolContext = {
      conversationId: `test-${randomUUID()}`,
      waId: "4915100000000",
      unitId: "unt-a80ad179fd0b", // Lindenhof Loft 31
    };

    for (const toolName of unitTools) {
      const tool = TOOLS_BY_NAME.get(toolName);
      assert.ok(tool, `missing tool ${toolName}`);
      const outcome = await tool.execute(
        { unitId: "unt-04d1cfc2733a" }, // Different unit: Lindenhof Studio 11
        context,
      );
      assert.equal(outcome.kind, "result");
      const out = outcome.output as { error?: string };
      assert.match(
        out.error ?? "",
        /not linked to this guest/i,
        `${toolName} should reject unauthorized unitId`,
      );
    }
  });

  it("allows reading the guest's own bound unitId", async () => {
    const context: ToolContext = {
      conversationId: `test-${randomUUID()}`,
      waId: "4915100000000",
      unitId: "unt-a80ad179fd0b",
    };
    const tool = TOOLS_BY_NAME.get("get_apartment")!;
    const outcome = await tool.execute({}, context);
    assert.equal(outcome.kind, "result");
    const out = outcome.output as { unitId?: string; error?: string };
    assert.equal(out.error, undefined);
    assert.equal(out.unitId, "unt-a80ad179fd0b");
  });
});

describe("Security invariant 3: knowledge base aiEligible & scope enforcement", () => {
  it("never returns non-aiEligible or unpublished knowledge entries", () => {
    const disallowedIds = new Set(
      knowledge()
        .filter((k) => k.aiEligible !== true || k.status !== "published")
        .map((k) => k.resourceId),
    );
    assert.ok(disallowedIds.size > 0, "dataset should contain non-aiEligible entries");

    const queries = ["boiler", "heating", "check-in", "wifi", "mould", "parking", "key"];
    for (const query of queries) {
      const hits = searchKnowledge(query, { limit: 20 });
      for (const hit of hits) {
        assert.ok(
          !disallowedIds.has(hit.id),
          `searchKnowledge("${query}") returned disallowed entry ${hit.id}`,
        );
      }
    }
  });
});

describe("Security invariant 4: code-enforced gating, handover, and closure guards", () => {
  it("gated tools return needs_approval instead of executing", async () => {
    const prevLimit = process.env.COMPENSATION_AUTO_LIMIT_EUR;
    delete process.env.COMPENSATION_AUTO_LIMIT_EUR;

    try {
      const context: ToolContext = {
        conversationId: `test-${randomUUID()}`,
        waId: "4915100000000",
        unitId: "unt-a80ad179fd0b",
      };

      const gatedCalls: Array<[string, Record<string, unknown>]> = [
        [
          "dispatch_vendor",
          {
            trade: "Heating engineer",
            reason: "Boiler F.28 after reset",
            urgency: "urgent",
            channel: "phone",
            vendorName: "Haustechnik Kowalczyk",
          },
        ],
        [
          "offer_compensation",
          { amount: 50, reason: "Cold apartment", form: "refund" },
        ],
        [
          "request_access_code",
          { what: "key_box_code", reason: "Smart lock battery dead" },
        ],
        ["offer_move", { reason: "No heating until Monday", nights: 2 }],
        ["change_booking", { change: "late_checkout", detail: "until 14:00" }],
        [
          "change_booking",
          { change: "extend_stay", detail: "2 nights", newCheckOutDate: "2099-01-03" },
        ],
        ["change_booking", { change: "early_checkin", detail: "09:00" }],
        ["contact_owner", { subject: "Boiler replacement", reason: "Over budget" }],
      ];

      for (const [name, args] of gatedCalls) {
        const tool = TOOLS_BY_NAME.get(name)!;
        const outcome = await tool.execute(args, context);
        assert.equal(
          outcome.kind,
          "needs_approval",
          `${name} must gate behind human approval`,
        );
      }
    } finally {
      if (prevLimit !== undefined) {
        process.env.COMPENSATION_AUTO_LIMIT_EUR = prevLimit;
      }
    }
  });

  it("escalate_to_human switches conversation to manual mode in code", async () => {
    const conversationId = `test-${randomUUID()}`;
    const context: ToolContext = { conversationId, waId: "4915100000000" };
    assert.equal(getMode(conversationId), "auto");

    const escalate = TOOLS_BY_NAME.get("escalate_to_human")!;
    await escalate.execute(
      { reason: "Gas smell reported", urgency: "urgent", channel: "phone" },
      context,
    );

    assert.equal(getMode(conversationId), "manual");
    const state = getAgentState(conversationId);
    assert.equal(state.needsAttention, true);
    assert.equal(state.handover?.urgency, "urgent");
  });

  it("closeCase refuses while approvals or actions are open, then succeeds once settled", () => {
    const conversationId = `test-${randomUUID()}`;
    const approval = createApproval({
      conversationId,
      action: "dispatch_vendor",
      subject: "heating engineer",
      title: "Someone needs to call a heating engineer",
      rationale: "F.28 fault",
      channel: "phone",
      facts: [{ label: "Urgency", value: "urgent" }],
    });

    const whilePending = closeCase(conversationId);
    assert.equal(whilePending.closed, false);

    const decided = decideApproval(approval.id, "approved");
    assert.ok(decided?.action, "approving should create an in_progress action");

    const whileInProgress = closeCase(conversationId);
    assert.equal(whileInProgress.closed, false);

    completeAction(decided.action.id, "Engineer confirmed 16:00", "done");

    const onceSettled = closeCase(conversationId);
    assert.equal(onceSettled.closed, true);
  });
});

describe("Security invariant 5: availability checks never leak guest PII", () => {
  it("detects S07 conflict without exposing any other guest's identity", () => {
    const res = checkAvailability({
      fromDate: "2026-11-30",
      toDate: "2026-12-07",
      currentUnitId: "unt-a3bd2dc97b50",
      currentReservationId: "rsv-42e3c5922f83",
      guests: 1,
    });
    assert.equal(res.ok, true);
    if (!res.ok) return;

    assert.equal(res.data.currentUnit?.available, false);
    assert.ok((res.data.currentUnit?.overlappingBookings ?? 0) >= 1);

    const serialized = JSON.stringify(res.data);
    assert.ok(!serialized.includes("@"), "availability leaked an email");
    assert.ok(!serialized.includes("rsv-"), "availability leaked a reservation ID");
    assert.ok(!serialized.includes("Laura"), "availability leaked another guest's name");
  });
});
