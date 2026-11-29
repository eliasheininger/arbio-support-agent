import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { emails, units, type OpsEmail } from "@/lib/arbio/data";
import { searchOpsEmails } from "@/lib/arbio/queries";

const LINDENHOF = "unt-6afae923ccc8";
const KANALBLICK = "unt-467bd4d4d64f";
const HOFGARTEN = "unt-a3bd2dc97b50";
const tool = TOOLS_BY_NAME.get("search_ops_emails")!;
const subjects = (unitId?: string, query?: string) =>
  searchOpsEmails(query, { unitId, limit: 100 }).map((e) => e.subject ?? "");

describe("the ops mailbox stays Arbio's", () => {
  it("is closed to somebody we cannot place, whatever they ask", async () => {
    for (const args of [{}, { query: "Heizung" }, { query: "Angebot" }]) {
      const outcome = await tool.execute(args, {
        conversationId: "t",
        waId: "999999999999",
      });
      assert.equal(outcome.kind, "result");
      const text = JSON.stringify(outcome);
      assert.match(text, /No apartment known yet/);
      assert.doesNotMatch(text, /subject/);
    }
    assert.deepEqual(subjects(undefined), []);
    assert.deepEqual(subjects("unt-nonsense"), []);
  });

  it("never shows quotes, invoices or complaints to any guest", () => {
    for (const unit of units())
      for (const query of [
        undefined,
        "Angebot Gastherme Therme Vaillant",
        "Lärmbeschwerde Polizei Musik",
        "invoice commission Booking",
        "Lindenhofer Kanalbogen Hofgartengasse",
      ]) {
        const text = JSON.stringify(
          searchOpsEmails(query, { unitId: unit.resourceId, limit: 100 }),
        );
        assert.doesNotMatch(
          text,
          /4\.380|Angebot|Polizei|beschwerde|invoice|Reiter/i,
          `${unit.profile?.name}: ${query}`,
        );
      }
  });

  it("shows a house its own notices and no other house's", () => {
    assert.deepEqual(subjects(LINDENHOF), [
      "WG: Wartungsarbeiten Heizung Vorderhaus",
    ]);
    assert.deepEqual(subjects(KANALBLICK), [
      "Neuer Türcode Am Kanalbogen 7 ab 01.12.2026",
    ]);
    assert.deepEqual(subjects(HOFGARTEN), []);
    assert.deepEqual(subjects(LINDENHOF, "Türcode Kanalbogen"), []);
  });

  it("says when a code changes, never what to", () => {
    const [notice] = searchOpsEmails("Türcode", { unitId: KANALBLICK });
    assert.match(notice.body ?? "", /01\.12\.2026/);
    assert.match(notice.body ?? "", /REDACTED/);
    assert.doesNotMatch(notice.body ?? "", /8124/);
  });

  it("shows neither senders nor their addresses", () => {
    const text = JSON.stringify(searchOpsEmails(undefined, { unitId: LINDENHOF }));
    assert.doesNotMatch(text, /@|fromName|attachments/);
  });
});

describe("mail that has not arrived yet", () => {
  const added: OpsEmail[] = [];
  afterEach(() => {
    for (const mail of added.splice(0)) emails().splice(emails().indexOf(mail), 1);
  });
  const arrive = (subject: string, body: string) => {
    const mail: OpsEmail = {
      id: "new",
      receivedAt: "2026-11-28T09:59:00+01:00",
      from: { name: "HV Brandl", email: "hv@example.com" },
      subject,
      body,
    };
    added.push(mail);
    emails().push(mail);
  };

  it("lets a notice for the house through, redacted", () => {
    arrive(
      "Wasser abgestellt Lindenhofer Straße 38",
      "Am Montag 9:00 kein Wasser. Der Code ist 4712. Fragen: 030 23125 986, hv@example.com",
    );
    const [notice] = searchOpsEmails("Wasser", { unitId: LINDENHOF });
    assert.match(notice.body ?? "", /Montag 9:00 kein Wasser/);
    assert.doesNotMatch(notice.body ?? "", /4712|23125|@/);
  });

  for (const [subject, body] of [
    ["Heizung Lindenhofer Str. 38", "Kosten der Reparatur: 900 EUR"],
    ["Heizung Lindenhofer Str. 38", "Beschwerde der Nachbarn über Top 12"],
    ["Heizung Lindenhofer Str. 38, HH 3. OG", "Termin am Dienstag"],
    ["Strom Lindenhofer Str. 38", "Betrifft Wohnung 21"],
    ["Mietvertrag Lindenhofer Str. 38", "Heizung laut Vertrag"],
    ["Schöne Grüße", "Bis bald in der Lindenhofer Str. 38"],
    ["Heizung Nebenstraße 1", "Wartung am Montag"],
  ]) {
    it(`keeps back "${subject}: ${body}"`, () => {
      arrive(subject, body);
      assert.deepEqual(subjects(LINDENHOF), [
        "WG: Wartungsarbeiten Heizung Vorderhaus",
      ]);
    });
  }
});
