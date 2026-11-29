import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  guideMessages,
  jobs,
  knowledge,
  people,
  properties,
  reservations,
  smartLocks,
  units,
} from "@/lib/arbio/data";
import {
  findPeople,
  getJobsForUnit,
  getLocksForUnit,
  getPropertyForUnit,
  getUnit,
  searchKnowledge,
} from "@/lib/arbio/queries";
import { redactText } from "@/lib/arbio/redact";

/** Every secret in the dataset, structured or only ever written in prose. */
function everySecret(): string[] {
  const found = new Set<string>(["1937", "2580", "8124", "Neukoelln2020"]);
  const add = (value?: string | null) => value && found.add(value);
  for (const code of smartLocks().accessCodes) add(code.code);
  for (const unit of units()) add(unit.profile?.wifiDetails?.password);
  for (const layer of [...units(), ...properties()])
    for (const step of layer.accessInfo?.checkInSteps ?? [])
      add(step.lock?.defaultCode);
  for (const reservation of reservations())
    for (const body of guideMessages(reservation.resourceId))
      for (const match of body.matchAll(/code:? (\d{4,8})/gi)) add(match[1]);
  return [...found];
}

describe("nothing the model can read holds a secret", () => {
  const secrets = everySecret();
  const clean = (label: string, view: unknown) => {
    const text = JSON.stringify(view);
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `${label} leaked ${secret}`);
    }
  };

  it("has secrets to look for, including the ones only in prose", () => {
    assert.ok(secrets.length > 30);
    for (const secret of ["4471", "8852", "3307", "95881"])
      assert.ok(secrets.includes(secret), secret);
    const articles = JSON.stringify(knowledge());
    assert.ok(secrets.some((secret) => articles.includes(secret)));
  });

  for (const unit of units()) {
    it(`${unit.profile?.name}: every read view`, () => {
      const unitId = unit.resourceId;
      clean("get_apartment", getUnit(unitId));
      clean("get_building", getPropertyForUnit(unitId));
      clean("get_scheduled_work", getJobsForUnit(unitId, 1000));
      clean("get_lock_status", getLocksForUnit(unitId));
      for (const query of [
        "code door gate building keypad keybox key box backup bike room",
        "wifi wlan passwort password router internet network",
        "keys arrival pickup garage parking heating pets luggage quiet mould",
      ]) {
        clean(
          "search_knowledge",
          searchKnowledge(query, { unitId, limit: 100 }),
        );
      }
    });
  }

  it("somebody we cannot place", () => {
    clean(
      "search_knowledge",
      searchKnowledge("code key wifi password door", { limit: 100 }),
    );
  });

  it("a job note a colleague wrote a code and a number into", () => {
    const job = jobs().find((j) => j.unitResourceId && j.notes)!;
    const notes = job.notes;
    job.notes = "Key box code 6620, call Sophie on +49 171 39200 53";
    try {
      const text = JSON.stringify(getJobsForUnit(job.unitResourceId!, 1000));
      assert.doesNotMatch(text, /6620|39200/);
    } finally {
      job.notes = notes;
    }
  });

  it("the contact details of anyone Arbio works with", () => {
    for (const person of people()) {
      const text = JSON.stringify(findPeople(person.name ?? "", 50));
      for (const contact of (person.contacts ?? []) as { value?: string }[])
        if (contact.value) assert.ok(!text.includes(contact.value));
    }
  });

  it("but still says that a code exists and how to get it", () => {
    const text = JSON.stringify(
      searchKnowledge("keypad key box", { unitId: "unt-04d1cfc2733a" }),
    );
    assert.match(text, /bike room/);
    assert.match(text, /requires request_access_code approval/);
  });
});

describe("codes and passwords however they are written", () => {
  for (const [text, secret] of [
    ["neue Code: 8125#", "8125"],
    ["der neue Code lautet: 8125#", "8125"],
    ["Der Code ist 4711.", "4711"],
    ["the new code is 5521", "5521"],
    ["PIN lautet 9931", "9931"],
    ["Schlüsseltresor 7734", "7734"],
    ["Bitte 8125# eingeben", "8125"],
    ["Haustürcode: 8125", "8125"],
    ["Code November 2026: **8125#**", "8125"],
    ["9931 is the new code", "9931"],
    ["Der neue Türcode\nab 01.12.2026\nlautet\n9931", "9931"],
    ["key box code 44 72", "44 72"],
    ["PIN: 8-1-2-5", "8-1-2-5"],
    ["Passwort: **Altbau2020**", "Altbau2020"],
    ["Password = hunter", "hunter"],
    ["das Passwort lautet sommer2021", "sommer2021"],
  ] as const) {
    it(JSON.stringify(text), () => {
      const out = redactText(text);
      assert.ok(!out.includes(secret), out);
      assert.match(out, /REDACTED/);
    });
  }
});

describe("a secret the dataset stores is removed with nothing around it", () => {
  it("Wi-Fi passwords, shared door codes and codes of a stay", () => {
    const stored = [
      ...units().map((unit) => unit.profile?.wifiDetails?.password),
      ...smartLocks().accessCodes.map((code) => code.code),
      "4471",
    ].filter((value): value is string => Boolean(value));
    assert.ok(stored.length > 20);
    for (const value of stored) {
      const out = redactText(`They all use ${value} over there.`);
      assert.ok(!out.includes(value), value);
    }
  });
});

describe("ordinary text survives", () => {
  for (const text of [
    "F.28 no ignition. Press the reset button for about 3 seconds.",
    "Error code 4711 on the dishwasher: clean the filter.",
    "Postcode 10437 Berlin, the bakery is next door.",
    "The boiler is from 2009, we recommend replacing it.",
    "Trafik: Mon to Sat 6 to 19, Sunday closed!!",
    "Offer: 4.380,00 EUR including fitting.",
    "The network and password are in the check-in guide and on the fridge.",
    "Keypad blinks red 3x. Very often it is the battery (4x AA).",
  ]) {
    it(JSON.stringify(text), () => assert.equal(redactText(text), text));
  }

  it("keeps the date a code changes", () => {
    const out = redactText("Neuer Türcode ab 01.12.2026, 00:00 Uhr: 8125#");
    assert.match(out, /01\.12\.2026, 00:00 Uhr/);
    assert.doesNotMatch(out, /8125/);
  });

  it("removes contact details only where asked to", () => {
    const text = "Rufen Sie 030 23125 986 an oder info@example.com";
    assert.equal(redactText(text), text);
    const out = redactText(text, { contacts: true });
    assert.doesNotMatch(out, /23125|@/);
  });
});
