/**
 * What an approved access request hands over.
 *
 * Server only, and only after a human has approved `request_access_code`:
 * everything here is a secret. Nothing in this file is reachable from a tool.
 *
 * Two endings, never a third. Either the code is on file beyond doubt and goes
 * to the guest, or a person has to find it and the task says what is known. A
 * code that is merely likely is not sent: the wrong one strands the guest at
 * the door, and the notes in this dataset do contradict each other.
 */

import { guideMessages, knowledge, snapshotNow, units } from "./data";
import {
  getAccessCodesForReservation,
  getBuildingDoorCode,
  getKeyBoxCodeForUnit,
  getWifiCredentialsForUnit,
  type ReservationView,
} from "./queries";

export type AccessRelease =
  | { kind: "send"; text: string; update: string }
  | {
      kind: "person";
      reason: string;
      /** Set when it is not settled that they may have it at all. */
      unverified?: true;
    };

/** A code as people write it: four to eight digits, sometimes closed by # or *. */
const CODE = /\b\d{4,8}\b[#*]?/;

/**
 * The line about the keys in the check-in message this guest was sent.
 *
 * Key box and locker codes are not in the lock system. The check-in message is
 * the record of what this guest was given, so repeating it invents nothing.
 */
function keyLineFromCheckInGuide(reservationId: string): string | undefined {
  const guide = guideMessages(reservationId).findLast((body) =>
    CODE.test(body),
  );
  return guide
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => /^(key box|keys:)/i.test(line) && CODE.test(line));
}

/** Free-text mentions of a key box code, with where each was found. */
function keyBoxNotes(unitId: string): string[] {
  const unit = units().find((u) => u.resourceId === unitId);
  const unitNotes = (unit?.operationalInfo as { notes?: string } | null)?.notes;
  const sources: [label: string, text: string | undefined][] = [
    ["apartment notes", unitNotes],
    ...knowledge()
      .filter((entry) =>
        entry.links?.some((link) => link.resourceId === unitId),
      )
      .map((entry): [string, string | undefined] => [
        `knowledge base, "${entry.latestRevision?.title ?? "untitled"}"`,
        entry.latestRevision?.bodyMarkdown,
      ]),
  ];
  return sources.flatMap(([label, text]) =>
    (text ?? "")
      .split("\n")
      .filter((line) => /key ?box/i.test(line) && CODE.test(line))
      .map((line) => `${label}: ${line.trim()}`),
  );
}

function doorCode(reservation: ReservationView): AccessRelease {
  const codes = getAccessCodesForReservation(reservation.reservationId);
  // Pick by the window the code is good for, not by its status label: the
  // dataset marks a code "scheduled" right up until check-in, so matching
  // on "active" finds nothing.
  //
  // Compared by date rather than by the minute. The snapshot is pinned to
  // one morning while the situations play out across the day — S02's guest
  // arrives at 23:40 on a code valid from 15:00 — so a minute-precise test
  // against a 10:00 clock would refuse a code that is good tonight.
  const today = snapshotNow().toISOString().slice(0, 10);
  const usable = codes.find((code) => {
    const from = code.validFrom?.slice(0, 10) ?? "0000-00-00";
    const until = code.validUntil?.slice(0, 10) ?? "9999-99-99";
    return from <= today && today <= until;
  });
  if (usable?.code) {
    return {
      kind: "send",
      text: `Your code is ${usable.code}. Enter it on the keypad and press the check mark.`,
      update: "Code sent to the guest.",
    };
  }
  if (codes.length > 0) {
    return {
      kind: "person",
      reason:
        "A code exists but is not valid yet or has expired — check the dates.",
    };
  }

  // Some buildings have one keypad code for everybody instead of one per
  // stay. It is still only for people staying there.
  const building =
    reservation.stayStatus === "in_progress"
      ? getBuildingDoorCode(reservation.unitId)
      : undefined;
  if (building) {
    return {
      kind: "send",
      text: `The building door code is ${building.code}. ${building.instructions ?? ""}`.trim(),
      update: ["Building door code sent to the guest.", building.note]
        .filter(Boolean)
        .join(" "),
    };
  }
  return {
    kind: "person",
    reason:
      "No access code on file for this booking — it has to be arranged another way.",
  };
}

function keyBoxCode(reservation: ReservationView): AccessRelease {
  const onFile = getKeyBoxCodeForUnit(reservation.unitId);
  if (onFile) {
    return {
      kind: "send",
      text: [`The key box code is ${onFile.code}.`, onFile.instructions]
        .filter(Boolean)
        .join(" "),
      update: "Key box code sent to the guest.",
    };
  }

  const fromGuide = keyLineFromCheckInGuide(reservation.reservationId);
  if (fromGuide) {
    return {
      kind: "send",
      text: `From your check-in message: ${fromGuide}`,
      update: "Key details sent again, as in the guest's check-in message.",
    };
  }

  const notes = keyBoxNotes(reservation.unitId);
  return {
    kind: "person",
    reason:
      notes.length > 0
        ? `No confirmed key box code. Check these before sending one — ${notes.join(" / ")}`
        : "No key box code on file for this apartment — it has to be arranged another way.",
  };
}

function wifiPassword(reservation: ReservationView): AccessRelease {
  const wifi = getWifiCredentialsForUnit(reservation.unitId);
  return wifi
    ? {
        kind: "send",
        text: `The Wi-Fi network is "${wifi.ssid}" and the password is "${wifi.password}".`,
        update: "Wi-Fi credentials sent to the guest.",
      }
    : {
        kind: "person",
        reason: "No Wi-Fi credentials on file for this apartment.",
      };
}

export function resolveAccessRelease(
  subject: string,
  reservation: ReservationView | undefined,
): AccessRelease {
  if (!reservation) {
    return {
      kind: "person",
      unverified: true,
      reason:
        "No booking matches this number — confirm who this is before sending anything.",
    };
  }
  // Key box codes and Wi-Fi passwords outlive a stay: the next guest is using
  // them. Nobody gets today's for a stay that has ended.
  if (reservation.stayStatus === "past") {
    return {
      kind: "person",
      unverified: true,
      reason: `Their last stay here ended on ${reservation.departureDate}. Nothing was sent.`,
    };
  }
  const wanted = subject.toLowerCase();
  if (wanted.includes("wifi")) return wifiPassword(reservation);
  if (wanted.includes("key box")) return keyBoxCode(reservation);
  return doorCode(reservation);
}
