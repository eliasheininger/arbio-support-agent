/**
 * How Arbio handles each kind of case.
 *
 * Deliberately not in the system prompt. Eleven processes on every turn would
 * be mostly irrelevant every time, and a prompt that long gets skimmed rather
 * than followed. The agent works out what it is dealing with, asks for the
 * one playbook it needs, and reads it properly.
 *
 * Server only — the files are on disk.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

const DIRECTORY = path.join(process.cwd(), "data", "playbooks");

/**
 * The catalogue the model chooses from.
 *
 * `when` is written for the model, not for a person: it is the only thing it
 * sees before deciding, so it says what the guest would have written rather
 * than naming an internal process.
 */
export const PLAYBOOKS: { id: string; when: string }[] = [
  {
    id: "something-broken",
    when: "Anything in the flat is broken or not working: boiler, heating, hob, fridge, washing machine, a leak, a blocked sink.",
  },
  {
    id: "cannot-get-in",
    when: "The guest cannot get into the building or the flat: a code that does not work, a dead keypad, a lost key, locked out.",
  },
  {
    id: "wifi",
    when: "Internet or wifi problems.",
  },
  {
    id: "not-clean",
    when: "The flat was dirty or not ready when the guest arrived.",
  },
  {
    id: "move-apartment",
    when: "The guest may have to move to a different flat, including double bookings.",
  },
  {
    id: "building-emergency",
    when: "Something affecting the whole building, especially at night or at a weekend: a leak from the ceiling, no heating or water for everyone, a power cut, a stuck lift, a broken house door.",
  },
  {
    id: "late-checkout",
    when: "The guest asks to check out later than their booking says.",
  },
  {
    id: "early-checkin",
    when: "The guest asks to arrive or check in earlier than their booking says.",
  },
  {
    id: "extend-stay",
    when: "The guest asks to stay extra nights.",
  },
  {
    id: "parking",
    when: "The guest asks about a parking space or a garage.",
  },
  {
    id: "missing-item",
    when: "The guest asks for an item: a baby cot, extra towels, an iron, or says something that should be in the flat is missing.",
  },
  {
    id: "no-written-process",
    when: "Pests, noise complaints, disputes with a booking platform, or pets — Arbio has no written process for these. Use it rather than stretching another playbook to fit.",
  },
];

const cache = new Map<string, string>();

export function playbookIds(): string[] {
  return PLAYBOOKS.map((entry) => entry.id);
}

export function loadPlaybook(id: string): string | undefined {
  if (!playbookIds().includes(id)) return undefined;
  const cached = cache.get(id);
  if (cached !== undefined) return cached;
  const text = readFileSync(path.join(DIRECTORY, `${id}.md`), "utf8");
  cache.set(id, text);
  return text;
}
