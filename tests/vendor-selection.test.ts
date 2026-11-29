import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { people, units } from "@/lib/arbio/data";
import {
  getPersonContact,
  listPeople,
  listVendors,
  resolvePerson,
} from "@/lib/arbio/queries";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";

const BERLIN_UNIT_ID = "unt-6afae923ccc8"; // Lindenhof Balcony 21 (Berlin)
const VIENNA_UNIT_ID = "unt-a3bd2dc97b50"; // Hofgarten Classic 3 (Wien)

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
    const callFact = outcome.proposal.facts.find((f) => f.label === "You call");
    assert.equal(callFact?.value, "No number on file");
  });

  it("find_team_or_vendor inherits Vienna city, handles missing/unknown unitId, and separates vendors from teamsAndStaff", async () => {
    const vienna = await runTool(
      "find_team_or_vendor",
      {},
      { conversationId: "test-conv", unitId: VIENNA_UNIT_ID },
    );
    assert.equal(vienna.kind, "result");
    const viennaOut = vienna.output as {
      apartmentArea?: { city?: string; country?: string; address?: string };
      vendors: { id: string; type?: string }[];
      teamsAndStaff: { id: string; type?: string }[];
    };
    assert.equal(viennaOut.apartmentArea?.city, "Wien");
    assert.ok(viennaOut.apartmentArea?.address, "expected inherited street address");

    const vendorIds = new Set(viennaOut.vendors.map((v) => v.id));
    for (const staff of viennaOut.teamsAndStaff) {
      assert.ok(!vendorIds.has(staff.id), `duplicate entry ${staff.id} in teamsAndStaff`);
      assert.notEqual(staff.type, "Tool");
      assert.notEqual(staff.type, "System");
    }

    const noUnit = await runTool(
      "find_team_or_vendor",
      {},
      { conversationId: "test-conv" },
    );
    assert.equal(noUnit.kind, "result");
    const noUnitOut = noUnit.output as {
      apartmentArea?: unknown;
      vendors: unknown[];
    };
    assert.equal(noUnitOut.apartmentArea, undefined);
    assert.equal(noUnitOut.vendors.length, listVendors().length);

    const unknownUnit = await runTool(
      "find_team_or_vendor",
      {},
      { conversationId: "test-conv", unitId: "unt-does-not-exist" },
    );
    assert.equal(unknownUnit.kind, "result");
    assert.equal(
      (unknownUnit.output as { apartmentArea?: unknown }).apartmentArea,
      undefined,
    );

    // Every unit in the dataset resolves an inherited city/area.
    for (const unit of units()) {
      const res = await runTool(
        "find_team_or_vendor",
        {},
        { conversationId: "test-conv", unitId: unit.resourceId },
      );
      assert.equal(res.kind, "result");
      const city = (res.output as { apartmentArea?: { city?: string } })
        .apartmentArea?.city;
      assert.ok(
        city === "Berlin" || city === "Wien",
        `expected Berlin or Wien for ${unit.resourceId}, got ${String(city)}`,
      );
    }
  });

  it("listPeople orders external vendors first and excludes Tool/System entries", () => {
    const vendors = listVendors();
    const directory = listPeople();

    assert.ok(vendors.length > 0);
    assert.deepEqual(
      directory.slice(0, vendors.length).map((p) => p.id),
      vendors.map((v) => v.id),
      "expected external vendors to appear first in listPeople()",
    );
    for (const entry of directory) {
      assert.notEqual(entry.type, "Tool");
      assert.notEqual(entry.type, "System");
    }

    // Tool and System entries cannot be resolved even by exact ID or name.
    for (const excluded of people().filter(
      (p) => p.type === "Tool" || p.type === "System",
    )) {
      assert.equal(resolvePerson({ id: excluded._id }), undefined);
      assert.equal(resolvePerson({ name: excluded.name }), undefined);
    }
  });

  it("resolvePerson prefers exact vendorId, falls back to vendorName on bogus id, and handles unknown vendors", async () => {
    const wagner = resolvePerson({ name: "Installateur Wagner" });
    const kowalczyk = resolvePerson({ name: "Haustechnik Kowalczyk" });
    assert.ok(wagner && kowalczyk);

    // Exact vendorId wins even if vendorName names someone else.
    const byId = resolvePerson({ id: wagner.id, name: kowalczyk.name });
    assert.equal(byId?.id, wagner.id);
    assert.equal(byId?.city, "Wien");

    // Unknown vendorId falls back to vendorName.
    const fallback = resolvePerson({
      id: "nonexistent-id-123",
      name: "ElektroBlitz Berlin",
    });
    assert.equal(fallback?.name, "ElektroBlitz Berlin");
    assert.equal(fallback?.city, "Berlin");

    // Completely unknown vendor preserves provided name cleanly with no contact.
    const outcome = await runTool(
      "dispatch_vendor",
      {
        trade: "Locksmith",
        reason: "Front door lock jammed.",
        urgency: "urgent",
        channel: "email",
        vendorId: "unknown-id",
        vendorName: "Schlüsseldienst Mitte",
      },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );
    assert.equal(outcome.kind, "needs_approval");
    assert.equal(outcome.proposal.party?.name, "Schlüsseldienst Mitte");
    assert.equal(outcome.proposal.party?.detail, "Locksmith");
    assert.equal(outcome.proposal.party?.contact, undefined);
    const emailFact = outcome.proposal.facts.find((f) => f.label === "Agent emails");
    assert.equal(emailFact?.value, "No address on file");
  });

  it("getPersonContact resolves by ID or name and returns undefined for missing channels", () => {
    const kowalczyk = resolvePerson({ name: "Haustechnik Kowalczyk" });
    assert.ok(kowalczyk);
    assert.equal(getPersonContact(kowalczyk.id, "phone"), kowalczyk.phone);
    assert.equal(getPersonContact(kowalczyk.id, "email"), kowalczyk.email);
    assert.equal(getPersonContact("Haustechnik Kowalczyk", "phone"), kowalczyk.phone);

    // Lena Hartmann has only an email contact on file, no phone number.
    assert.ok(getPersonContact("Lena Hartmann", "email"));
    assert.equal(getPersonContact("Lena Hartmann", "phone"), undefined);
  });

  it("dispatch_vendor description never leaks any raw contact value from people.json", () => {
    const tool = TOOLS_BY_NAME.get("dispatch_vendor");
    assert.ok(tool);
    for (const person of people()) {
      for (const contact of (person.contacts ?? []) as { value?: string }[]) {
        if (contact.value) {
          assert.ok(
            !tool.description.includes(contact.value),
            `dispatch_vendor description leaked raw contact ${contact.value}`,
          );
        }
      }
    }
  });

  it("tool describe() formats vendor metadata and indefinite articles cleanly", async () => {
    const findTool = TOOLS_BY_NAME.get("find_team_or_vendor");
    const dispatchTool = TOOLS_BY_NAME.get("dispatch_vendor");
    assert.ok(findTool && dispatchTool);

    const findOutcome = await runTool(
      "find_team_or_vendor",
      {},
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );
    const findDesc = findTool.describe({}, findOutcome);
    assert.equal(findDesc.doneTitle, "Loaded vendors & teams");
    assert.equal(findDesc.description, `${listVendors().length} vendors · Berlin`);

    const elektro = resolvePerson({ name: "ElektroBlitz Berlin" });
    assert.ok(elektro);
    const dispatchDesc = dispatchTool.describe({
      trade: "Electrician",
      channel: "email",
      vendorId: elektro.id,
    });
    assert.equal(dispatchDesc.doneTitle, "Requested vendor dispatch");
    assert.equal(dispatchDesc.description, "Email electrician · ElektroBlitz Berlin");

    const dispatchOutcome = await runTool(
      "dispatch_vendor",
      {
        trade: "Electrician",
        reason: "Kitchen circuit breaker keeps tripping.",
        urgency: "high",
        channel: "email",
        vendorId: elektro.id,
      },
      { conversationId: "test-conv", unitId: BERLIN_UNIT_ID },
    );
    assert.equal(dispatchOutcome.kind, "needs_approval");
    assert.equal(dispatchOutcome.proposal.title, "Agent wants to email an electrician");
  });
});
