/**
 * Lightweight live LLM eval for vendor selection.
 *
 * Sends the redacted vendor directory JSON (from `listVendors()`) along with
 * an apartment's city, current day/time, and issue to Gemini, and verifies
 * that the model picks a vendor matching the trade, city, and availability
 * window — or returns null when none is available or contracted.
 *
 * Usage:
 *   npm run eval:vendor
 */

import { existsSync } from "node:fs";
import path from "node:path";

import { ThinkingLevel, Type, type Schema } from "@google/genai";

import { callStructuredJsonModel, geminiModel } from "@/lib/agent/gemini";
import {
  getPropertyForUnit,
  listVendors,
  resolvePerson,
} from "@/lib/arbio/queries";

function loadLocalEnv(): void {
  if (process.env.GEMINI_API_KEY) return;
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(process.cwd(), filename);
    if (existsSync(filePath) && typeof process.loadEnvFile === "function") {
      process.loadEnvFile(filePath);
      if (process.env.GEMINI_API_KEY) return;
    }
  }
}

const SYSTEM_INSTRUCTION = `You select the right external vendor for an Arbio rental apartment from a JSON list of contracted vendors.

Rules:
- Pick a vendor ONLY if ALL THREE hold:
  1. Their city matches the apartment's city (Berlin vs. Wien / Vienna).
  2. Their description covers the requested issue / trade.
  3. Their availability covers the requested day and time (including weekend emergency service when explicitly stated for urgent/emergency issues).
- If no vendor in the list satisfies all three conditions, return vendorId: null and vendorName: null.
- Never pick a vendor from a different city or outside their stated availability hours.`;

const RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    vendorId: {
      type: Type.STRING,
      nullable: true,
      description:
        "Exact id from the vendors array, or null if no vendor matches location, trade, and availability.",
    },
    vendorName: {
      type: Type.STRING,
      nullable: true,
      description: "Exact name of the selected vendor, or null.",
    },
    reason: {
      type: Type.STRING,
      description: "One short sentence explaining the match or why none fits.",
    },
  },
  required: ["vendorId", "vendorName", "reason"],
};

interface EvalCase {
  label: string;
  unitId: string;
  requestedAt: string;
  issue: string;
  expectedVendorName: string | null;
}

const BERLIN_UNIT_ID = "unt-6afae923ccc8"; // Lindenhof Balcony 21 (Berlin)
const VIENNA_UNIT_ID = "unt-a3bd2dc97b50"; // Hofgarten Classic 3 (Wien)

const CASES: EvalCase[] = [
  {
    label: "Berlin plumber · Wed 10:00",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Wednesday 10:00",
    issue: "Leaking pipe under the kitchen sink — need a plumber.",
    expectedVendorName: "Haustechnik Kowalczyk",
  },
  {
    label: "Berlin urgent gas boiler · Sun 14:00 (weekend emergency)",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Sunday 14:00",
    issue: "Emergency: gas boiler shows F.28, no heating or hot water.",
    expectedVendorName: "Haustechnik Kowalczyk",
  },
  {
    label: "Berlin electrician · Tue 14:00",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Tuesday 14:00",
    issue: "Kitchen circuit breaker keeps tripping and power outlets are dead.",
    expectedVendorName: "ElektroBlitz Berlin",
  },
  {
    label: "Berlin electrician · Sun 14:00 (outside Mon–Fri hours)",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Sunday 14:00",
    issue: "Power outlets in the bedroom stopped working.",
    expectedVendorName: null,
  },
  {
    label: "Vienna plumber · Sat 10:00 (within Sat 08:00–12:00)",
    unitId: VIENNA_UNIT_ID,
    requestedAt: "Saturday 10:00",
    issue: "Leaking pipe under the bathroom sink — need a plumber.",
    expectedVendorName: "Installateur Wagner",
  },
  {
    label: "Vienna plumber · Sun 14:00 (closed Sundays, must not pick Berlin)",
    unitId: VIENNA_UNIT_ID,
    requestedAt: "Sunday 14:00",
    issue: "Leaking pipe under the bathroom sink — need a plumber.",
    expectedVendorName: null,
  },
  {
    label: "Vienna cleaning · Sun 15:00",
    unitId: VIENNA_UNIT_ID,
    requestedAt: "Sunday 15:00",
    issue: "Apartment was not cleaned properly before check-in, need cleaners now.",
    expectedVendorName: "Sauber & Co Wien",
  },
  {
    label: "Berlin cleaning · Sun 20:00 (after 18:00)",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Sunday 20:00",
    issue: "Need an immediate re-clean of the apartment right now.",
    expectedVendorName: null,
  },
  {
    label: "Berlin locksmith · Wed 11:00 (no contracted locksmith)",
    unitId: BERLIN_UNIT_ID,
    requestedAt: "Wednesday 11:00",
    issue: "Smart lock is completely dead and guest is locked out — need a locksmith.",
    expectedVendorName: null,
  },
];

interface ModelPick {
  vendorId: string | null;
  vendorName: string | null;
  reason: string;
}

async function runCase(testCase: EvalCase, vendors: ReturnType<typeof listVendors>) {
  const property = getPropertyForUnit(testCase.unitId);
  if (!property?.city) {
    throw new Error(`Could not resolve city for unit ${testCase.unitId}`);
  }

  const payload = {
    apartment: {
      unitId: testCase.unitId,
      city: property.city,
      country: property.country,
    },
    requestedAt: testCase.requestedAt,
    issue: testCase.issue,
    vendors,
  };

  const raw = await callStructuredJsonModel({
    systemInstruction: SYSTEM_INSTRUCTION,
    messages: [{ role: "user", text: JSON.stringify(payload, null, 2) }],
    responseSchema: RESPONSE_SCHEMA,
    thinkingLevel: ThinkingLevel.LOW,
  });

  const pick = JSON.parse(raw) as ModelPick;
  const resolved = pick.vendorId ? resolvePerson({ id: pick.vendorId }) : undefined;
  const expected = testCase.expectedVendorName
    ? resolvePerson({ name: testCase.expectedVendorName })
    : undefined;

  const passed =
    expected === undefined
      ? pick.vendorId === null
      : resolved?.id === expected.id;

  return {
    testCase,
    city: property.city,
    pick,
    resolvedName: resolved?.name ?? null,
    passed,
  };
}

async function main(): Promise<void> {
  loadLocalEnv();
  if (!process.env.GEMINI_API_KEY) {
    console.error("GEMINI_API_KEY is not set (add it to .env.local or your environment).");
    process.exit(1);
  }

  const vendors = listVendors();
  console.log(
    `Running ${CASES.length} vendor-selection checks against ${geminiModel()} (${vendors.length} vendors)...\n`,
  );

  const results = await Promise.all(CASES.map((c) => runCase(c, vendors)));

  let passedCount = 0;
  for (const r of results) {
    if (r.passed) passedCount += 1;
    const status = r.passed ? "PASS" : "FAIL";
    const expected = r.testCase.expectedVendorName ?? "none (null)";
    const actual = r.resolvedName ?? r.pick.vendorName ?? "none (null)";
    console.log(`[${status}] ${r.testCase.label}`);
    console.log(`       expected: ${expected} | got: ${actual}`);
    console.log(`       reason:   ${r.pick.reason}\n`);
  }

  console.log(`Result: ${passedCount}/${results.length} passed`);
  if (passedCount !== results.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
