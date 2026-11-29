/**
 * A window into what the agent just did.
 *
 * Tool calls are the part of a turn nobody can see. The guest gets a sentence,
 * the operator gets a card, and the decision behind both — which tools ran,
 * with what arguments, and what came back — happens in a server process with
 * no UI. When a reply is wrong, the useful question is almost always "what did
 * it look at?", and without this there is no way to ask it.
 *
 * A ring buffer in memory: development visibility, not an audit trail. The
 * durable record belongs in the transcript, which the store cannot hold yet.
 */

import { randomUUID } from "node:crypto";

export type ActivityType = "tool" | "turn";

export interface ActivityEntry {
  id: string;
  at: string;
  type: ActivityType;
  /** Groups everything that happened in one turn. */
  turnId: string;
  conversationId: string;
  waId: string;
  /** Tool entries: the tool's name. Turn entries: how the turn ended. */
  name: string;
  gate?: "auto" | "approval";
  args?: Record<string, unknown>;
  /** A short, readable form of what came back. Truncated on purpose. */
  summary?: string;
}

/** Enough to replay a conversation or two; small enough to never matter. */
const LIMIT = 200;

const GLOBAL_KEY = Symbol.for("arbio.agent.activity");
type GlobalWithLog = typeof globalThis & { [GLOBAL_KEY]?: ActivityEntry[] };

function log(): ActivityEntry[] {
  const scope = globalThis as GlobalWithLog;
  scope[GLOBAL_KEY] ??= [];
  return scope[GLOBAL_KEY];
}

/** One line of readable output, however large the real result was. */
export function summarise(value: unknown, max = 180): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  text = (text ?? "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function record(entry: Omit<ActivityEntry, "id" | "at">): void {
  const entries = log();
  entries.push({ ...entry, id: randomUUID(), at: new Date().toISOString() });
  if (entries.length > LIMIT) entries.splice(0, entries.length - LIMIT);
}

/** Newest first, which is the order anyone reads a log in. */
export function recentActivity(limit = 60): ActivityEntry[] {
  return log().slice(-limit).reverse();
}

export function clearActivityForConversation(conversationId: string): void {
  const entries = log();
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].conversationId === conversationId) {
      entries.splice(i, 1);
    }
  }
}

export function clearActivity(): void {
  log().length = 0;
}
