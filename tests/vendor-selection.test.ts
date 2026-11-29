import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { people } from "@/lib/arbio/data";
import { listVendors, resolvePerson } from "@/lib/arbio/queries";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";

const BERLIN_UNIT_ID = "unt-6afae923ccc8"; // Lindenhof Loft 31 (Berlin)
const VIENNA_UNIT_ID = "unt-b3e7bf0209e2"; // Hofgarten (Wien)

async function runTool(
  name: string,
  args: Record<string, unknown>,
  context: { conversationId: string; unitId?: string },
) {
  const tool = TOOLS_BY_NAME.get(name);
  assert.ok(tool, `tool ${name} should exist`);
  return tool.execute(args, { waId: "4915112345678", ...context });
}

describe("vendor listing and selection", () => {
  it("find_team_or_vendor returns the full vendor list and apartment area without string-matching", async () => {
    // Previously "plumber" returned [] because people.json says "plumbing", not "plumber".
    const outcome = await runTool(
      "find_team_or_vendor",
      { query: "plumber Berlin" },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );

    assert.equal(outcome.kind, "result");
    const output = outcome.output as {
      apartmentArea?: { city?: string; country?: string; address?: string };
      vendors: { id: string; name?: string; city?: string; contactChannels: string[] }[];
      teamsAndStaff: { id: string; name?: string }[];
    };

    assert.equal(output.apartmentArea?.city, "Berlin");
    assert.ok(output.vendors.length >= 6, "expected all contracted vendors to be returned");
    assert.ok(
      output.vendors.some((v) => v.name === "Haustechnik Kowalczyk" && v.city === "Berlin"),
      "expected Berlin heating/plumbing vendor in full list",
    );
    assert.ok(
      output.vendors.some((v) => v.name === "Installateur Wagner" && v.city === "Wien"),
      "expected Vienna vendor in full list",
    );

    // Security invariant: no raw phone numbers or email addresses in LLM output.
    const serialized = JSON.stringify(output);
    assert.ok(!serialized.includes("@"), "leaked email address");
    for (const person of people()) {
      for (const contact of (person.contacts ?? []) as { value?: string }[]) {
        if (contact.value) {
          assert.ok(
            !serialized.includes(contact.value),
            `leaked raw contact ${contact.value}`,
          );
        }
      }
    }
  });

  it("find_team_or_vendor works with no query argument at all", async () => {
    const outcome = await runTool(
      "find_team_or_vendor",
      {},
      { conversationId: "test-conv", unitId: VIENNA_UNIT_ID },
    );

    assert.equal(outcome.kind, "result");
    const output = outcome.output as {
      vendors: { id: string; name?: string }[];
    };
    assert.equal(output.vendors.length, listVendors().length);
  });

  it("dispatch_vendor exposes the redacted vendor list in its tool description", () => {
    const tool = TOOLS_BY_NAME.get("dispatch_vendor");
    assert.ok(tool, "dispatch_vendor tool should exist");

    for (const vendor of listVendors()) {
      assert.ok(
        tool.description.includes(vendor.id),
        `expected vendor id ${vendor.id} in dispatch_vendor description`,
      );
      if (vendor.name) {
        assert.ok(
          tool.description.includes(vendor.name),
          `expected vendor name ${vendor.name} in dispatch_vendor description`,
        );
      }
    }

    assert.ok(!tool.description.includes("@"), "dispatch_vendor description leaked email");
    assert.ok(!tool.description.includes("+49"), "dispatch_vendor description leaked DE phone");
    assert.ok(!tool.description.includes("+43"), "dispatch_vendor description leaked AT phone");
  });

  it("dispatch_vendor resolves selected vendor by vendorId and populates contact for the frontend", async () => {
    const kowalczyk = resolvePerson({ name: "Haustechnik Kowalczyk" });
    assert.ok(kowalczyk, "expected Haustechnik Kowalczyk in dataset");

    const outcome = await runTool(
      "dispatch_vendor",
      {
        trade: "Heating engineer",
        reason: "Vaillant boiler shows F.28 after reset.",
        urgency: "urgent",
        channel: "phone",
        vendorId: kowalczyk.id,
        vendorName: kowalczyk.name,
        estimatedCost: "180 EUR call-out plus hours",
      },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );

    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.party?.name, "Haustechnik Kowalczyk");
    assert.equal(outcome.proposal.party?.detail, "Heating engineer · Berlin");
    assert.equal(outcome.proposal.party?.contact, "+49 30 23125 986");

    const callFact = outcome.proposal.facts.find((f) => f.label === "You call");
    assert.equal(callFact?.value, "+49 30 23125 986");
  });

  it("dispatch_vendor resolves company name or decorated vendorName when vendorId is omitted", async () => {
    const outcome = await runTool(
      "dispatch_vendor",
      {
        trade: "Plumber",
        reason: "Leaking pipe under sink.",
        urgency: "high",
        channel: "email",
        vendorName: "Haustechnik Kowalczyk GmbH",
      },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );

    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.party?.name, "Haustechnik Kowalczyk");
    assert.equal(outcome.proposal.party?.contact, "auftrag@kowalczyk-haustechnik.example");
  });

  it("dispatch_vendor handles trades with no contracted vendor cleanly", async () => {
    const outcome = await runTool(
      "dispatch_vendor",
      {
        trade: "Locksmith",
        reason: "Smart lock dead and no backup key on site.",
        urgency: "urgent",
        channel: "phone",
      },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );

    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.party?.name, "Locksmith");
    assert.equal(outcome.proposal.party?.detail, "No vendor chosen yet");
    assert.equal(outcome.proposal.party?.contact, undefined);
  });
});
