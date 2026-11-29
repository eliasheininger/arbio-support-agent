import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, it } from "node:test";

import { resolveConversationBooking } from "@/lib/agent/booking";
import {
  advancePhase,
  getAgentState,
  MAX_VERIFICATION_ATTEMPTS,
} from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import type { ToolContext } from "@/lib/agent/tools/types";
import { resolveAccessRelease } from "@/lib/arbio/access-release";
import { reservations } from "@/lib/arbio/data";
import {
  canonicalPhone,
  verifyReservationByBookingAndName,
} from "@/lib/arbio/queries";
import { recordInbound } from "@/lib/conversations/store";

before(() => {
  delete process.env.DATABASE_URL;
});

const verifyTool = TOOLS_BY_NAME.get("verify_booking")!;
const findBookingTool = TOOLS_BY_NAME.get("find_booking")!;
const getApartmentTool = TOOLS_BY_NAME.get("get_apartment")!;

// Pick real reservations from the vendored dataset.
const TOM = reservations().find((r) => r.resourceId === "rsv-daf3e599dedf")!;
const MICHAL = reservations().find((r) => r.resourceId === "rsv-8e182e9a7ff1")!;
const ACTIVE_RESERVATION = reservations().find(
  (r) =>
    r.lifecycleState !== "cancelled" &&
    (r.arrivalDate ?? "") <= "2026-11-28" &&
    (r.departureDate ?? "") >= "2026-11-28" &&
    Boolean(r.channelReservationId) &&
    Boolean(r.guest?.fullName) &&
    Boolean(r.guest?.phone),
)!;

describe("verifyReservationByBookingAndName", () => {
  it("matches by channelReservationId, externalId, or resourceId with full name", () => {
    for (const id of [
      TOM.channelReservationId!,
      `#${TOM.channelReservationId!}`,
      ` ${TOM.externalId!} `,
      TOM.resourceId.toUpperCase(),
    ]) {
      const match = verifyReservationByBookingAndName(id, "Tom Hartley");
      assert.equal(match?.reservationId, TOM.resourceId, `expected match for ${id}`);
    }
  });

  it("handles diacritics, casing, and 'Last, First' name order", () => {
    const ascii = verifyReservationByBookingAndName(
      MICHAL.channelReservationId!,
      "michal wisniewska",
    );
    assert.equal(ascii?.reservationId, MICHAL.resourceId);

    const reversed = verifyReservationByBookingAndName(
      TOM.channelReservationId!,
      "Hartley, Tom",
    );
    assert.equal(reversed?.reservationId, TOM.resourceId);
  });

  it("rejects partial names, wrong names, or wrong booking numbers", () => {
    assert.equal(
      verifyReservationByBookingAndName(TOM.channelReservationId!, "Tom"),
      undefined,
    );
    assert.equal(
      verifyReservationByBookingAndName(TOM.channelReservationId!, "Hartley"),
      undefined,
    );
    assert.equal(
      verifyReservationByBookingAndName(TOM.channelReservationId!, "Jane Doe"),
      undefined,
    );
    assert.equal(
      verifyReservationByBookingAndName("0000000000", "Tom Hartley"),
      undefined,
    );
    assert.equal(
      verifyReservationByBookingAndName("123", "Tom Hartley"),
      undefined,
    );
  });
});

describe("verify_booking tool and conversation binding", () => {
  it("blocks apartment reads until verified, then binds booking and unlocks authorized reads", async () => {
    const conversationId = `test-${randomUUID()}`;
    const unknownWaId = "4917099988877";
    const context: ToolContext = { conversationId, waId: unknownWaId };

    // Before verification: find_booking finds nothing, get_apartment is refused.
    const beforeFind = await findBookingTool.execute({}, context);
    assert.equal(beforeFind.kind, "result");
    assert.deepEqual((beforeFind.output as { bookings: unknown[] }).bookings, []);

    const beforeApt = await getApartmentTool.execute(
      { unitId: ACTIVE_RESERVATION.unitResourceId },
      context,
    );
    assert.equal(beforeApt.kind, "result");
    assert.match(
      (beforeApt.output as { error?: string }).error ?? "",
      /not linked to this guest/i,
    );

    // Verify with booking number + full name.
    const verified = await verifyTool.execute(
      {
        bookingId: ACTIVE_RESERVATION.channelReservationId!,
        fullName: ACTIVE_RESERVATION.guest!.fullName!,
      },
      context,
    );
    assert.equal(verified.kind, "result");
    const out = verified.output as {
      verified: boolean;
      booking?: { reservationId: string; unitId: string };
    };
    assert.equal(out.verified, true);
    assert.equal(out.booking?.reservationId, ACTIVE_RESERVATION.resourceId);

    // Context is updated immediately for the rest of the turn.
    assert.equal(context.reservationId, ACTIVE_RESERVATION.resourceId);
    assert.equal(context.unitId, ACTIVE_RESERVATION.unitResourceId);

    // Server-side resolver and find_booking now return the verified booking.
    assert.equal(
      resolveConversationBooking(conversationId, unknownWaId)?.reservationId,
      ACTIVE_RESERVATION.resourceId,
    );
    const afterFind = await findBookingTool.execute({}, context);
    assert.equal(afterFind.kind, "result");
    assert.equal(
      (afterFind.output as { verifiedFromAlternatePhone?: boolean })
        .verifiedFromAlternatePhone,
      true,
    );

    // Authorized apartment read succeeds; a different apartment is still blocked.
    const afterApt = await getApartmentTool.execute({}, context);
    assert.equal(afterApt.kind, "result");
    assert.equal(
      (afterApt.output as { unitId?: string }).unitId,
      ACTIVE_RESERVATION.unitResourceId,
    );

    const otherUnit = reservations().find(
      (r) => r.unitResourceId !== ACTIVE_RESERVATION.unitResourceId,
    )!.unitResourceId;
    const wrongApt = await getApartmentTool.execute({ unitId: otherUnit }, context);
    assert.equal(wrongApt.kind, "result");
    assert.match(
      (wrongApt.output as { error?: string }).error ?? "",
      /not linked to this guest/i,
    );

    // Approved access release can now resolve the verified booking (not "unverified").
    const release = resolveAccessRelease(
      "wifi password",
      resolveConversationBooking(conversationId, unknownWaId),
    );
    assert.notEqual(
      release.kind === "person" ? release.unverified : false,
      true,
    );
  });

  it("tells the operator an access code would go to a number not on the booking", async () => {
    const accessTool = TOOLS_BY_NAME.get("request_access_code")!;
    const facts = async (context: ToolContext) => {
      const outcome = await accessTool.execute(
        { what: "door_code", reason: "Locked out" },
        context,
      );
      assert.equal(outcome.kind, "needs_approval");
      return (outcome as { proposal: { facts: { label: string; value: string }[] } })
        .proposal.facts;
    };

    // The booking's own phone: no extra warning.
    const own: ToolContext = {
      conversationId: `test-${randomUUID()}`,
      waId: ACTIVE_RESERVATION.guest!.phone!.replace(/\D/g, ""),
    };
    assert.equal((await facts(own)).some((f) => f.label === "Writing from"), false);

    // Verified from another phone: the card says so, and how.
    const other: ToolContext = {
      conversationId: `test-${randomUUID()}`,
      waId: "4917011122233",
    };
    await verifyTool.execute(
      {
        bookingId: ACTIVE_RESERVATION.channelReservationId!,
        fullName: ACTIVE_RESERVATION.guest!.fullName!,
      },
      other,
    );
    const shown = await facts(other);
    assert.equal(shown.find((f) => f.label === "Writing from")?.value, "A number not on the booking");
    assert.match(shown.find((f) => f.label === "Identity checked")?.value ?? "", /Booking number and full name only/);
  });

  it("surfaces redacted prior conversation context from the guest's registered phone", async () => {
    const registeredWaId = canonicalPhone(ACTIVE_RESERVATION.guest!.phone);
    const recorded = await recordInbound({
      providerMessageId: `msg-${randomUUID()}`,
      waId: registeredWaId,
      profileName: ACTIVE_RESERVATION.guest!.fullName,
      kind: "text",
      text: "The heater in the bedroom stopped working and my phone is at 2% battery.",
      createdAt: new Date().toISOString(),
    });
    assert.equal(recorded.status, "recorded");
    if (recorded.status !== "recorded") return;
    advancePhase(recorded.conversation.id, "Investigating bedroom heating");

    const newConversationId = `test-${randomUUID()}`;
    const friendWaId = "4917011122233";
    const context: ToolContext = {
      conversationId: newConversationId,
      waId: friendWaId,
    };

    const outcome = await verifyTool.execute(
      {
        bookingId: ACTIVE_RESERVATION.channelReservationId!,
        fullName: ACTIVE_RESERVATION.guest!.fullName!,
      },
      context,
    );
    assert.equal(outcome.kind, "result");
    const serialized = JSON.stringify(outcome.output);
    assert.ok(
      serialized.includes("heater in the bedroom"),
      "expected prior thread message in verify_booking result",
    );
    assert.ok(
      serialized.includes("Investigating bedroom heating"),
      "expected prior open stage in verify_booking result",
    );
    assert.ok(
      !serialized.includes(registeredWaId),
      "verify_booking must not expose the guest's registered phone number",
    );
  });

  it("locks verification after repeated failed attempts even if valid details follow", async () => {
    const conversationId = `test-${randomUUID()}`;
    const context: ToolContext = { conversationId, waId: "4917055566677" };

    for (let i = 0; i < MAX_VERIFICATION_ATTEMPTS; i += 1) {
      const attempt = await verifyTool.execute(
        { bookingId: "WRONG99999", fullName: "Wrong Name" },
        context,
      );
      assert.equal(attempt.kind, "result");
      const out = attempt.output as { verified: boolean; locked?: boolean };
      assert.equal(out.verified, false);
      if (i === MAX_VERIFICATION_ATTEMPTS - 1) {
        assert.equal(out.locked, true);
      }
    }

    assert.equal(getAgentState(conversationId).needsAttention, true);

    // Even valid credentials must now be refused because the conversation is locked.
    const afterLock = await verifyTool.execute(
      {
        bookingId: ACTIVE_RESERVATION.channelReservationId!,
        fullName: ACTIVE_RESERVATION.guest!.fullName!,
      },
      context,
    );
    assert.equal(afterLock.kind, "result");
    assert.equal((afterLock.output as { verified: boolean }).verified, false);
    assert.equal((afterLock.output as { locked?: boolean }).locked, true);
    assert.equal(context.reservationId, undefined);
  });
});
