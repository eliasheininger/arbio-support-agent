import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import type { ToolContext } from "@/lib/agent/tools/types";
import { jobs, knowledge, reservations } from "@/lib/arbio/data";
import { getUnit, searchKnowledge } from "@/lib/arbio/queries";

const KANALBLICK_LOFT = "unt-01c572fed84c";
const CARLOS = "rsv-7d4f21c4d58c"; // arrives today, garage booked
const TOBIAS = "rsv-844fbcc19919"; // leaves today, no garage

const changeBooking = TOOLS_BY_NAME.get("change_booking")!;
const askEarly = (reservationId?: string) => {
  const context: ToolContext = {
    conversationId: "test",
    waId: "0",
    unitId: KANALBLICK_LOFT,
    reservationId,
  };
  return changeBooking.execute(
    { change: "early_checkin", detail: "09:00" },
    context,
  );
};

describe("early check-in is only automatic on the arrival day", () => {
  const cleaning = jobs().find(
    (job) =>
      job.unitResourceId === KANALBLICK_LOFT &&
      job.scheduledDate === "2026-11-28",
  )!;
  const original = { ...cleaning };
  const finish = () => {
    cleaning.status = "finished";
    cleaning.finishedAt = "2026-11-28T09:50:00+01:00";
  };
  const extra: (typeof cleaning)[] = [];
  afterEach(() => {
    Object.assign(cleaning, original);
    for (const job of extra.splice(0)) jobs().splice(jobs().indexOf(job), 1);
  });
  const addJob = (patch: Partial<typeof cleaning>) => {
    const job = { ...original, jobId: -1, ...patch };
    extra.push(job);
    jobs().push(job);
  };

  it("asks a person while the departure cleaning is open", async () => {
    assert.equal((await askEarly(CARLOS)).kind, "needs_approval");
  });

  it("answers today's arrival once the departure cleaning is closed", async () => {
    finish();
    const outcome = await askEarly(CARLOS);
    assert.equal(outcome.kind, "result");
  });

  it("asks a person for a guest who arrives another day", async () => {
    finish();
    const later = reservations().find(
      (r) =>
        r.unitResourceId === KANALBLICK_LOFT &&
        (r.arrivalDate ?? "") > "2026-12-02" &&
        r.lifecycleState !== "cancelled",
    )!;
    assert.equal((await askEarly(later.resourceId)).kind, "needs_approval");
  });

  it("asks a person for the guest who is leaving, or nobody known", async () => {
    finish();
    assert.equal((await askEarly(TOBIAS)).kind, "needs_approval");
    assert.equal((await askEarly(undefined)).kind, "needs_approval");
  });

  it("asks a person while a repair is planned today", async () => {
    finish();
    addJob({ department: "maintenance", status: "not_started", finishedAt: null });
    assert.equal((await askEarly(CARLOS)).kind, "needs_approval");
  });

  it("asks a person while another cleaning is still open", async () => {
    finish();
    addJob({ status: "not_started", finishedAt: null });
    assert.equal((await askEarly(CARLOS)).kind, "needs_approval");
  });

  it("does not take a finished extra cleaning for the departure cleaning", async () => {
    finish();
    cleaning.reservationResourceId = CARLOS;
    assert.equal((await askEarly(CARLOS)).kind, "needs_approval");
  });
});

describe("garage access follows the booking", () => {
  it("is shown to a guest who booked the space", () => {
    const unit = getUnit(KANALBLICK_LOFT, { reservationId: CARLOS });
    assert.match(unit?.parking?.instructions ?? "", /Remote control/);
  });

  it("is withheld from a guest who did not", () => {
    for (const reservationId of [TOBIAS, undefined]) {
      const unit = getUnit(KANALBLICK_LOFT, { reservationId });
      assert.equal(unit?.parking?.instructions, null);
      const hits = searchKnowledge("garage parking", {
        unitId: KANALBLICK_LOFT,
        reservationId,
      });
      const text = JSON.stringify(hits);
      assert.match(text, /only for guests who booked it/);
      assert.doesNotMatch(text, /drawer|Kanalgasse/);
    }
  });

  it("still gives free street parking advice", () => {
    const unit = getUnit("unt-a80ad179fd0b");
    assert.match(unit?.parking?.instructions ?? "", /Street parking/);
  });
});

describe("knowledge is scoped to the guest's building", () => {
  it("returns nothing building-specific to somebody we cannot place", () => {
    const cityWide = new Set(
      knowledge()
        .filter((k) => k.links?.every((link) => link.resourceType === "city"))
        .map((k) => k.resourceId),
    );
    for (const query of ["code", "key box", "wifi router", "heating", "Sunday"]) {
      for (const hit of searchKnowledge(query, { limit: 50 })) {
        assert.ok(cityWide.has(hit.id), `${query} returned ${hit.title}`);
      }
    }
  });

  it("never returns another building's articles", () => {
    const hits = searchKnowledge("code door key box wifi router garage", {
      unitId: "unt-a3bd2dc97b50", // Hofgarten, Vienna
      limit: 50,
    });
    const text = JSON.stringify(hits);
    assert.doesNotMatch(text, /Kanalblick|Lindenhof|Studio 11|Stadtbahn Studio/);
  });

  it("only returns published entries cleared for automated use", () => {
    const blocked = knowledge().find((k) => k.aiEligible !== true)!;
    const title = blocked.latestRevision?.title ?? "";
    const ids = searchKnowledge(title, { limit: 50 }).map((hit) => hit.id);
    assert.ok(!ids.includes(blocked.resourceId));
  });
});

describe("check-in steps", () => {
  it("keep every way through a door, not just the first", () => {
    const steps = getUnit("unt-cab3955b7c25")!.accessSteps;
    assert.match(JSON.stringify(steps), /owner can hand over the keys/);
  });
});
