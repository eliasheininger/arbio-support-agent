import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { reservations, units } from "@/lib/arbio/data";
import { checkAvailability } from "@/lib/arbio/queries";

const BALCONY_21 = "unt-6afae923ccc8";
const check = (fromDate: string, toDate: string, guests = 1) =>
  checkAvailability({ fromDate, toDate, currentUnitId: BALCONY_21, guests });

describe("check_availability", () => {
  for (const [from, to] of [
    ["2026-13-45", "2026-99-99"],
    ["2026-02-30", "2026-03-02"],
    ["tomorrow", "2026-12-02"],
    ["2026-12-05", "2026-12-05"],
    ["2026-12-05", "2026-12-04"],
    ["2020-01-01", "2020-01-05"],
  ])
    it(`refuses ${from} to ${to}`, () =>
      assert.equal(check(from, to).ok, false));

  it("tells somebody we cannot place nothing", async () => {
    const outcome = await TOOLS_BY_NAME.get("check_availability")!.execute(
      { fromDate: "2026-12-16", toDate: "2026-12-18" },
      { conversationId: "t", waId: "999999999999" },
    );
    assert.match(JSON.stringify(outcome), /No apartment known yet/);
    assert.doesNotMatch(JSON.stringify(outcome), /unt-/);
  });

  it("marks a flat with a defect on file and offers it last", () => {
    const found = check("2026-12-16", "2026-12-18");
    assert.ok(found.ok);
    if (!found.ok) return;
    const flats = found.data.alternatives;
    const marked = flats.filter((flat) => flat.needsCheck).map((f) => f.name);
    assert.ok(marked.includes("Lindenhof Garden Flat 02"), String(marked)); // mould
    const firstMarked = flats.findIndex((flat) => flat.needsCheck);
    assert.ok(flats.slice(firstMarked).every((flat) => flat.needsCheck));
  });

  it("says only that there is a defect, not what", () => {
    const found = check("2026-12-16", "2026-12-18");
    assert.doesNotMatch(JSON.stringify(found), /mould|ventilate|drum|F\.28/i);
  });

  it("never offers a flat that is booked or too small", () => {
    const [from, to] = ["2026-12-16", "2026-12-18"];
    const found = check(from, to, 4);
    assert.ok(found.ok);
    if (!found.ok) return;
    assert.ok(found.data.alternatives.length > 0);
    for (const flat of found.data.alternatives) {
      const unit = units().find((u) => u.resourceId === flat.unitId);
      assert.ok((unit?.maxOccupancy ?? 0) >= 4, flat.name);
      const clash = reservations().some(
        (r) =>
          r.unitResourceId === flat.unitId &&
          !["cancelled", "expired", "no_show"].includes(r.lifecycleState ?? "") &&
          (r.arrivalDate ?? "") < to &&
          (r.departureDate ?? "") > from,
      );
      assert.ok(!clash, flat.name);
    }
  });
});
