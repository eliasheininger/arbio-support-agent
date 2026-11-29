/**
 * How Arbio handles each kind of case.
 *
 * Deliberately not in the system prompt. Twelve processes on every turn would
 * be mostly irrelevant every time, and a prompt that long gets skimmed rather
 * than followed. The agent works out what it is dealing with, asks for the
 * one playbook it needs, and reads it properly.
 *
 * Built-in playbooks are `data/playbooks/*.md`. Learned ones start as a draft
 * written by `learner.ts` from a resolved case, and become loadable only when
 * an operator approves them (`decideDraft`). There is no other way in: a
 * learned playbook is prompt text for every future guest, and it was written
 * by a model reading what one guest typed.
 *
 * Stored in Postgres when the tables exist, mirrored to
 * `data/playbooks/learned/*.md`. Without a database the files are the store.
 *
 * Server only — the files are on disk.
 */

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { databaseUrl } from "@/lib/db/client";

import {
  approveDraftRow,
  deletePlaybookRow,
  insertDraftRow,
  loadStoredPlaybooks,
  rejectDraftRow,
  type PlaybookDraft,
  type PlaybookKind,
  type StoredPlaybookRecord,
} from "./playbook-store";

export type { PlaybookDraft } from "./playbook-store";

const BUILTIN_DIRECTORY = path.join(process.cwd(), "data", "playbooks");

function learnedDirectory(): string {
  const override = process.env.PLAYBOOKS_LEARNED_DIR?.trim();
  return override
    ? path.resolve(override)
    : path.join(BUILTIN_DIRECTORY, "learned");
}

export interface PlaybookEntry {
  id: string;
  label: string;
  when: string;
  source: "built-in" | "learned";
  updatedAt?: string;
  sourceConversationIds?: string[];
  rationale?: string;
}

/**
 * The built-in catalogue.
 *
 * `when` is written for the model, not for a person: it is the only thing it
 * sees before deciding, so it says what the guest would have written rather
 * than naming an internal process.
 */
export const BUILT_IN_PLAYBOOKS: PlaybookEntry[] = [
  {
    id: "something-broken",
    label: "Broken appliance or fault",
    when: "Anything in the flat is broken or not working: boiler, heating, hob, fridge, washing machine, a leak, a blocked sink.",
    source: "built-in",
  },
  {
    id: "cannot-get-in",
    label: "Lockout or access issue",
    when: "The guest cannot get into the building or the flat: a code that does not work, a dead keypad, a lost key, locked out.",
    source: "built-in",
  },
  {
    id: "wifi",
    label: "Wi-Fi or internet",
    when: "Internet or wifi problems.",
    source: "built-in",
  },
  {
    id: "not-clean",
    label: "Cleaning issue",
    when: "The flat was dirty or not ready when the guest arrived.",
    source: "built-in",
  },
  {
    id: "move-apartment",
    label: "Apartment move",
    when: "The guest may have to move to a different flat, including double bookings.",
    source: "built-in",
  },
  {
    id: "building-emergency",
    label: "Building emergency",
    when: "Something affecting the whole building, especially at night or at a weekend: a leak from the ceiling, no heating or water for everyone, a power cut, a stuck lift, a broken house door.",
    source: "built-in",
  },
  {
    id: "late-checkout",
    label: "Late check-out",
    when: "The guest asks to check out later than their booking says.",
    source: "built-in",
  },
  {
    id: "early-checkin",
    label: "Early check-in",
    when: "The guest asks to arrive or check in earlier than their booking says.",
    source: "built-in",
  },
  {
    id: "extend-stay",
    label: "Stay extension",
    when: "The guest asks to stay extra nights.",
    source: "built-in",
  },
  {
    id: "parking",
    label: "Parking",
    when: "The guest asks about a parking space or a garage.",
    source: "built-in",
  },
  {
    id: "missing-item",
    label: "Missing item",
    when: "The guest asks for an item: a baby cot, extra towels, an iron, or says something that should be in the flat is missing.",
    source: "built-in",
  },
  {
    id: "no-written-process",
    label: "General escalation",
    when: "Cases with no matching playbook above (e.g. pests, noise complaints, disputes with a booking platform, pets, or unfamiliar edge cases). Use it rather than stretching another playbook to fit.",
    source: "built-in",
  },
];

const BUILT_IN_BY_ID = new Map(
  BUILT_IN_PLAYBOOKS.map((entry) => [entry.id, entry]),
);

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_SLUGS = new Set(["no-written-process", "readme", "index"]);

/**
 * Valid kebab-case playbook id. Prevents path traversal, odd filenames, and
 * overwriting the fallback playbook.
 */
export function isValidPlaybookSlug(id: string): boolean {
  if (!id || id.length < 2 || id.length > 48) return false;
  if (RESERVED_SLUGS.has(id)) return false;
  return SLUG_PATTERN.test(id);
}

export function isBuiltInPlaybook(id: string): boolean {
  return BUILT_IN_BY_ID.has(id);
}

/* Cache, filled from Postgres or disk ------------------------------------- */

/**
 * How long a process trusts what it loaded. Another instance may approve or
 * remove a playbook, and this one should notice without a restart.
 */
const REFRESH_MS = 15_000;

/**
 * Each learned playbook adds a line to a tool description sent with every
 * model call, so the number of them is bounded.
 */
export const MAX_LEARNED_PLAYBOOKS = 30;

interface PlaybookCache {
  builtinContent: Map<string, string>;
  learned: Map<string, StoredPlaybookRecord>;
  /** Keyed by the built-in's id, without the `.addendum` suffix. */
  addenda: Map<string, StoredPlaybookRecord>;
  /** Pending drafts, keyed by draft id. */
  drafts: Map<string, PlaybookDraft>;
  /** Where the maps came from, so a changed directory is noticed. */
  diskLoadedDir?: string;
  loadedAt: number;
  loading?: Promise<void>;
  /** Bumped by every local write, so a refresh that raced one is discarded. */
  version: number;
}

const GLOBAL_KEY = Symbol.for("arbio.agent.playbooks.v2");
type GlobalWithPlaybooks = typeof globalThis & { [GLOBAL_KEY]?: PlaybookCache };

function cache(): PlaybookCache {
  const scope = globalThis as GlobalWithPlaybooks;
  scope[GLOBAL_KEY] ??= {
    builtinContent: new Map(),
    learned: new Map(),
    addenda: new Map(),
    drafts: new Map(),
    loadedAt: 0,
    version: 0,
  };
  return scope[GLOBAL_KEY];
}

export function invalidatePlaybookCache(): void {
  delete (globalThis as GlobalWithPlaybooks)[GLOBAL_KEY];
}

/* Frontmatter serialisation ----------------------------------------------- */

function escapeYamlString(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, " ").trim());
}

function unquoteYamlString(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function serializeLearnedFile(record: StoredPlaybookRecord): string {
  const lines = [
    "---",
    `id: ${record.id}`,
    `kind: ${record.kind}`,
    `label: ${escapeYamlString(record.label)}`,
    `when: ${escapeYamlString(record.when)}`,
    `updatedAt: ${escapeYamlString(record.updatedAt)}`,
    `sourceConversationIds: ${JSON.stringify(record.sourceConversationIds)}`,
  ];
  if (record.rationale) {
    lines.push(`rationale: ${escapeYamlString(record.rationale)}`);
  }
  lines.push("---", "", record.content.trim(), "");
  return lines.join("\n");
}

function parseLearnedFile(
  raw: string,
  fallbackId: string,
  fallbackKind: "learned" | "addendum",
): StoredPlaybookRecord | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) return undefined;

  const header = match[1];
  const body = match[2].trim();
  if (!body) return undefined;

  const fields = new Map<string, string>();
  for (const line of header.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key) fields.set(key, value);
  }

  const id = unquoteYamlString(fields.get("id") ?? fallbackId);
  const kind =
    unquoteYamlString(fields.get("kind") ?? fallbackKind) === "addendum"
      ? "addendum"
      : "learned";
  const label = unquoteYamlString(fields.get("label") ?? id);
  const when = unquoteYamlString(fields.get("when") ?? "");
  const updatedAt = unquoteYamlString(
    fields.get("updatedAt") ?? new Date().toISOString(),
  );
  const rationale = fields.has("rationale")
    ? unquoteYamlString(fields.get("rationale")!)
    : undefined;

  let sourceConversationIds: string[] = [];
  const rawIds = fields.get("sourceConversationIds");
  if (rawIds) {
    try {
      const parsed = JSON.parse(rawIds);
      if (Array.isArray(parsed)) {
        sourceConversationIds = parsed.filter(
          (v): v is string => typeof v === "string",
        );
      }
    } catch {
      // Ignore malformed list; keep empty.
    }
  }

  return {
    id,
    kind,
    label,
    when,
    content: body,
    sourceConversationIds,
    rationale,
    updatedAt,
  };
}

function fill(records: StoredPlaybookRecord[], drafts: PlaybookDraft[]): void {
  const store = cache();
  store.learned.clear();
  store.addenda.clear();
  store.drafts.clear();
  for (const record of records) {
    if (record.kind === "addendum") {
      const target = record.id.replace(/\.addendum$/, "");
      if (isValidPlaybookSlug(target) && isBuiltInPlaybook(target)) {
        store.addenda.set(target, record);
      }
    } else if (isValidPlaybookSlug(record.id) && !isBuiltInPlaybook(record.id)) {
      store.learned.set(record.id, record);
    }
  }
  for (const draft of drafts) store.drafts.set(draft.id, draft);
}

function draftsDirectory(): string {
  return path.join(learnedDirectory(), "drafts");
}

function listFiles(dir: string, extension: string): string[] {
  try {
    return readdirSync(dir).filter((file) => file.endsWith(extension));
  } catch {
    // Nothing learned yet.
    return [];
  }
}

function loadFromDisk(): void {
  const dir = learnedDirectory();
  const records: StoredPlaybookRecord[] = [];
  const drafts: PlaybookDraft[] = [];

  for (const file of listFiles(dir, ".md")) {
    // The filename is the identity: a frontmatter id cannot redirect it.
    const id = file.slice(0, -".md".length);
    const kind: PlaybookKind = id.endsWith(".addendum") ? "addendum" : "learned";
    try {
      const raw = readFileSync(path.join(dir, file), "utf8");
      const parsed = parseLearnedFile(raw, id, kind);
      if (parsed) records.push({ ...parsed, id, kind });
    } catch {
      // Skip an unreadable file rather than breaking every turn.
    }
  }

  for (const file of listFiles(draftsDirectory(), ".json")) {
    try {
      drafts.push(
        JSON.parse(
          readFileSync(path.join(draftsDirectory(), file), "utf8"),
        ) as PlaybookDraft,
      );
    } catch {
      // As above.
    }
  }

  fill(records, drafts);
  cache().diskLoadedDir = dir;
}

/**
 * For the synchronous readers. Only reads disk when there is no database to
 * wait for: with one, `ensurePlaybooksLoaded` decides which source applies.
 */
function ensureDiskWithoutDatabase(): void {
  if (databaseUrl()) return;
  if (cache().diskLoadedDir !== learnedDirectory()) loadFromDisk();
}

async function refresh(): Promise<void> {
  const before = cache().version;
  const stored = await loadStoredPlaybooks();
  const store = cache();

  if (stored === "unavailable") {
    if (store.diskLoadedDir !== learnedDirectory()) loadFromDisk();
  } else if (stored === "error") {
    // Keep what we have; a cold process has nothing, and the mirror is better.
    if (store.loadedAt === 0) loadFromDisk();
  } else if (store.version === before) {
    fill(stored.records, stored.drafts);
  } else {
    // A local approval landed while we were reading. Try again next time.
    return;
  }
  store.loadedAt = Date.now();
}

/** Await at every entry point that reads playbooks. Cheap when fresh. */
export function ensurePlaybooksLoaded(): Promise<void> {
  const store = cache();
  if (store.loadedAt && Date.now() - store.loadedAt < REFRESH_MS) {
    return Promise.resolve();
  }
  store.loading ??= refresh()
    .catch((cause) => console.error("[playbooks] refresh failed", cause))
    .finally(() => {
      store.loading = undefined;
    });
  return store.loading;
}

/* Reading ----------------------------------------------------------------- */

/**
 * Built-ins plus approved learned playbooks. Learned ones sit before
 * `no-written-process`, so the model meets the specific ones first.
 */
export function listPlaybooks(): PlaybookEntry[] {
  ensureDiskWithoutDatabase();
  const learned: PlaybookEntry[] = [...cache().learned.values()].map((rec) => ({
    id: rec.id,
    label: rec.label,
    when: rec.when,
    source: "learned",
    updatedAt: rec.updatedAt,
    sourceConversationIds: rec.sourceConversationIds,
    rationale: rec.rationale,
  }));
  const fallback = BUILT_IN_BY_ID.get("no-written-process")!;
  return [
    ...BUILT_IN_PLAYBOOKS.filter((entry) => entry !== fallback),
    ...learned,
    fallback,
  ];
}

export function playbookIds(): string[] {
  return listPlaybooks().map((entry) => entry.id);
}

export function playbookLabel(id: string): string | undefined {
  ensureDiskWithoutDatabase();
  return BUILT_IN_BY_ID.get(id)?.label ?? cache().learned.get(id)?.label;
}

export function loadPlaybook(id: string): string | undefined {
  ensureDiskWithoutDatabase();
  const store = cache();

  if (!BUILT_IN_BY_ID.has(id)) return store.learned.get(id)?.content;

  let base = store.builtinContent.get(id);
  if (base === undefined) {
    base = readFileSync(path.join(BUILTIN_DIRECTORY, `${id}.md`), "utf8");
    store.builtinContent.set(id, base);
  }
  const addendum = store.addenda.get(id);
  if (!addendum) return base;
  return `${base.trimEnd()}\n\n## Learned edge cases\n\n${addendum.content.trim()}\n`;
}

export function listPlaybookDetails(): Array<
  PlaybookEntry & { content: string; hasAddendum?: boolean }
> {
  return listPlaybooks().map((entry) => ({
    ...entry,
    content: loadPlaybook(entry.id) ?? "",
    hasAddendum:
      entry.source === "built-in" ? cache().addenda.has(entry.id) : undefined,
  }));
}

/** Suggestions waiting for an operator, oldest first. */
export function listDrafts(): PlaybookDraft[] {
  ensureDiskWithoutDatabase();
  return [...cache().drafts.values()].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
}

export function pendingDraftFor(targetId: string): PlaybookDraft | undefined {
  return listDrafts().find((draft) => draft.targetId === targetId);
}

/** The approved text a draft for this target would replace, if any. */
function liveRecord(
  targetId: string,
  kind: PlaybookKind,
): StoredPlaybookRecord | undefined {
  const store = cache();
  return kind === "addendum"
    ? store.addenda.get(targetId)
    : store.learned.get(targetId);
}

/* Writing ----------------------------------------------------------------- */

/** Files are a mirror or a fallback; a read-only filesystem is expected. */
function writeFileQuietly(dir: string, file: string, content: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, file), content, "utf8");
  } catch (error) {
    console.warn(`[playbooks] could not write ${file} to disk`, error);
  }
}

function removeFileQuietly(dir: string, file: string): void {
  try {
    const target = path.join(dir, file);
    if (existsSync(target)) unlinkSync(target);
  } catch {
    // As above.
  }
}

export interface DraftInput {
  targetId: string;
  label: string;
  when: string;
  content: string;
  rationale: string;
  evidence: string[];
  warnings: string[];
  conversationId: string;
}

/**
 * Store a suggestion. It is not loadable until an operator approves it.
 *
 * One pending draft per playbook: a newer one takes over the older one's
 * sources and evidence, and the learner has been shown its text.
 */
export async function saveDraft(input: DraftInput): Promise<PlaybookDraft> {
  if (!isValidPlaybookSlug(input.targetId)) {
    throw new Error(`Invalid playbook slug: ${input.targetId}`);
  }
  ensureDiskWithoutDatabase();

  const kind: PlaybookKind = isBuiltInPlaybook(input.targetId)
    ? "addendum"
    : "learned";
  const previous = pendingDraftFor(input.targetId);
  const draft: PlaybookDraft = {
    id: randomUUID(),
    targetId: input.targetId,
    kind,
    label: input.label,
    when: input.when,
    content: input.content,
    baseContent: liveRecord(input.targetId, kind)?.content,
    rationale: input.rationale,
    evidence: [...new Set([...(previous?.evidence ?? []), ...input.evidence])],
    warnings: input.warnings,
    sourceConversationIds: [
      ...new Set([
        ...(previous?.sourceConversationIds ?? []),
        input.conversationId,
      ]),
    ],
    createdAt: new Date().toISOString(),
  };

  await insertDraftRow(draft);

  const store = cache();
  store.version += 1;
  if (previous) {
    store.drafts.delete(previous.id);
    removeFileQuietly(draftsDirectory(), `${previous.id}.json`);
  }
  store.drafts.set(draft.id, draft);
  writeFileQuietly(
    draftsDirectory(),
    `${draft.id}.json`,
    JSON.stringify(draft, null, 2),
  );
  return draft;
}

export type DraftDecision =
  | { ok: true; draft: PlaybookDraft }
  | { ok: false; code: "not_found" | "gone" | "stale" | "full"; error: string };

function forgetDraft(draft: PlaybookDraft): void {
  const store = cache();
  store.version += 1;
  store.drafts.delete(draft.id);
  removeFileQuietly(draftsDirectory(), `${draft.id}.json`);
}

/** The only way a learned playbook becomes live. Called by an operator. */
export async function decideDraft(
  draftId: string,
  decision: "approved" | "rejected",
): Promise<DraftDecision> {
  ensureDiskWithoutDatabase();
  const store = cache();
  const draft = store.drafts.get(draftId);
  if (!draft) {
    return {
      ok: false,
      code: "not_found",
      error: "This suggestion has already been decided or replaced.",
    };
  }

  const gone = {
    ok: false,
    code: "gone",
    error: "Somebody else has already decided this suggestion.",
  } as const;
  const stale = {
    ok: false,
    code: "stale",
    error:
      "The playbook has changed since this suggestion was written. Reject it; the next similar case will suggest again.",
  } as const;

  if (decision === "rejected") {
    const result = await rejectDraftRow(draft.id);
    // A second click may have got here first while we were waiting.
    if (!store.drafts.has(draft.id)) return gone;
    forgetDraft(draft);
    return result === "ok" ? { ok: true, draft } : gone;
  }

  const live = liveRecord(draft.targetId, draft.kind);
  if (
    draft.kind === "learned" &&
    !live &&
    store.learned.size >= MAX_LEARNED_PLAYBOOKS
  ) {
    return {
      ok: false,
      code: "full",
      error: `There are already ${MAX_LEARNED_PLAYBOOKS} learned playbooks. Remove one first.`,
    };
  }
  if (live?.content !== draft.baseContent) return stale;

  const record: StoredPlaybookRecord = {
    id:
      draft.kind === "addendum" ? `${draft.targetId}.addendum` : draft.targetId,
    kind: draft.kind,
    label: draft.label,
    when: draft.when,
    content: draft.content,
    sourceConversationIds: [
      ...new Set([
        ...(live?.sourceConversationIds ?? []),
        ...draft.sourceConversationIds,
      ]),
    ],
    rationale: draft.rationale,
    updatedAt: new Date().toISOString(),
  };

  const result = await approveDraftRow(draft, record);
  if (result === "stale") return stale;
  if (!store.drafts.has(draft.id)) return gone;
  if (result === "gone") {
    forgetDraft(draft);
    return gone;
  }

  forgetDraft(draft);
  if (draft.kind === "addendum") store.addenda.set(draft.targetId, record);
  else store.learned.set(record.id, record);
  writeFileQuietly(
    learnedDirectory(),
    `${record.id}.md`,
    serializeLearnedFile(record),
  );
  return { ok: true, draft };
}

/** Remove a learned playbook, or an addendum by its `<built-in>.addendum` id. */
export async function deleteLearnedPlaybook(id: string): Promise<boolean> {
  ensureDiskWithoutDatabase();
  const store = cache();
  const target = id.replace(/\.addendum$/, "");
  const isAddendum = id.endsWith(".addendum");

  if (!(isAddendum ? store.addenda.has(target) : store.learned.has(id))) {
    return false;
  }
  await deletePlaybookRow(id);
  store.version += 1;
  if (isAddendum) store.addenda.delete(target);
  else store.learned.delete(id);
  removeFileQuietly(learnedDirectory(), `${id}.md`);
  return true;
}
