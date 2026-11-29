/**
 * Postgres persistence for learned playbooks and the drafts behind them.
 *
 * When the tables are reachable they are the source of truth, because several
 * server processes share them. With no DATABASE_URL, or before the migration
 * has been applied, `playbooks.ts` falls back to files on disk.
 *
 * Three outcomes are kept apart on purpose. "Unavailable" (no database or no
 * table) is a supported way to run. A failed write is a fault and throws: an
 * operator who clicked Approve must not be told it worked when it did not.
 */

import type postgres from "postgres";

import { databaseUrl, db } from "@/lib/db/client";

/** Postgres's "undefined_table". Anything else is a real fault. */
const UNDEFINED_TABLE = "42P01";

/** Latched, so a missing migration costs one failed query, not one per turn. */
let tableMissing = false;

function isMissingTable(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code !== UNDEFINED_TABLE) return false;
  if (!tableMissing) {
    tableMissing = true;
    console.warn(
      "[playbooks] public.playbooks does not exist — learned playbooks are " +
        "kept on local disk only. Apply supabase/migrations/*_playbooks.sql " +
        "and restart.",
    );
  }
  return true;
}

function enabled(): boolean {
  return Boolean(databaseUrl()) && !tableMissing;
}

function toIso(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : String(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string")
    : [];
}

export type PlaybookKind = "learned" | "addendum";

export interface StoredPlaybookRecord {
  id: string;
  kind: PlaybookKind;
  label: string;
  when: string;
  content: string;
  sourceConversationIds: string[];
  rationale?: string;
  updatedAt: string;
}

export interface PlaybookDraft {
  id: string;
  /** Slug of a learned playbook, or the built-in an addendum belongs to. */
  targetId: string;
  kind: PlaybookKind;
  label: string;
  when: string;
  content: string;
  /** The live text this was written against. Undefined when there was none. */
  baseContent?: string;
  rationale: string;
  /** What a person said or decided that backs this up, quoted. */
  evidence: string[];
  /** Things a reviewer should look at twice. */
  warnings: string[];
  sourceConversationIds: string[];
  createdAt: string;
}

export interface StoredPlaybooks {
  records: StoredPlaybookRecord[];
  drafts: PlaybookDraft[];
}

/**
 * `unavailable`: no database or no table, so use disk instead.
 * `error`: the database is there but did not answer, so keep what we have.
 */
export type LoadResult = StoredPlaybooks | "unavailable" | "error";

interface PlaybookRow {
  id: string;
  kind: PlaybookKind;
  label: string;
  when_to_use: string;
  content: string;
  metadata: Record<string, unknown> | null;
  updated_at: Date | string;
}

interface DraftRow {
  id: string;
  target_id: string;
  kind: PlaybookKind;
  label: string;
  when_to_use: string;
  content: string;
  base_content: string | null;
  rationale: string;
  evidence: unknown;
  warnings: unknown;
  source_conversation_ids: unknown;
  created_at: Date | string;
}

export async function loadStoredPlaybooks(): Promise<LoadResult> {
  if (!enabled()) return "unavailable";
  try {
    const sql = db();
    const [rows, drafts] = await Promise.all([
      sql<PlaybookRow[]>`
        select id, kind, label, when_to_use, content, metadata, updated_at
        from public.playbooks
        order by created_at
      `,
      sql<DraftRow[]>`
        select id, target_id, kind, label, when_to_use, content, base_content,
               rationale, evidence, warnings, source_conversation_ids, created_at
        from public.playbook_drafts
        where status = 'pending'
        order by created_at
      `,
    ]);
    return {
      records: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        label: row.label,
        when: row.when_to_use,
        content: row.content,
        sourceConversationIds: strings(row.metadata?.sourceConversationIds),
        rationale:
          typeof row.metadata?.rationale === "string"
            ? row.metadata.rationale
            : undefined,
        updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
      })),
      drafts: drafts.map((row) => ({
        id: row.id,
        targetId: row.target_id,
        kind: row.kind,
        label: row.label,
        when: row.when_to_use,
        content: row.content,
        baseContent: row.base_content ?? undefined,
        rationale: row.rationale,
        evidence: strings(row.evidence),
        warnings: strings(row.warnings),
        sourceConversationIds: strings(row.source_conversation_ids),
        createdAt: toIso(row.created_at) ?? new Date().toISOString(),
      })),
    };
  } catch (error) {
    if (isMissingTable(error)) return "unavailable";
    console.error("[playbooks] could not load learned playbooks", error);
    return "error";
  }
}

/** Store a pending draft, superseding any older one for the same playbook. */
export async function insertDraftRow(draft: PlaybookDraft): Promise<void> {
  if (!enabled()) return;
  try {
    await db().begin(async (tx) => {
      await tx`
        update public.playbook_drafts
        set status = 'superseded', decided_at = now()
        where target_id = ${draft.targetId} and status = 'pending'
      `;
      await tx`
        insert into public.playbook_drafts (
          id, target_id, kind, label, when_to_use, content, base_content,
          rationale, evidence, warnings, source_conversation_ids, created_at
        ) values (
          ${draft.id}, ${draft.targetId}, ${draft.kind}, ${draft.label},
          ${draft.when}, ${draft.content}, ${draft.baseContent ?? null},
          ${draft.rationale}, ${tx.json(draft.evidence)},
          ${tx.json(draft.warnings)}, ${tx.json(draft.sourceConversationIds)},
          ${draft.createdAt}
        )
      `;
    });
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}

/** `gone`: somebody else decided it first. `stale`: the live text moved on. */
export type DecisionResult = "ok" | "gone" | "stale";

/** Claim the draft. Only one caller can: the status check is in the query. */
async function claimDraft(
  tx: postgres.TransactionSql,
  draftId: string,
  status: "approved" | "rejected",
): Promise<boolean> {
  const claimed = await tx`
    update public.playbook_drafts
    set status = ${status}, decided_at = now()
    where id = ${draftId} and status = 'pending'
    returning id
  `;
  return claimed.length > 0;
}

/** Rolls the claim back without surfacing as a fault. */
class StaleDraft extends Error {}

export async function approveDraftRow(
  draft: PlaybookDraft,
  record: StoredPlaybookRecord,
): Promise<DecisionResult> {
  if (!enabled()) return "ok";
  try {
    return await db().begin(async (tx): Promise<DecisionResult> => {
      if (!(await claimDraft(tx, draft.id, "approved"))) return "gone";

      const [current] = await tx<Array<{ content: string }>>`
        select content from public.playbooks where id = ${record.id} for update
      `;
      if (current?.content !== draft.baseContent) throw new StaleDraft();

      const metadata = {
        sourceConversationIds: record.sourceConversationIds,
        ...(record.rationale ? { rationale: record.rationale } : {}),
      };
      await tx`
        insert into public.playbooks
          (id, kind, label, when_to_use, content, metadata)
        values (
          ${record.id}, ${record.kind}, ${record.label}, ${record.when},
          ${record.content}, ${tx.json(metadata)}
        )
        on conflict (id) do update set
          kind        = excluded.kind,
          label       = excluded.label,
          when_to_use = excluded.when_to_use,
          content     = excluded.content,
          metadata    = excluded.metadata
      `;
      return "ok";
    });
  } catch (error) {
    if (error instanceof StaleDraft) return "stale";
    if (isMissingTable(error)) return "ok";
    throw error;
  }
}

export async function rejectDraftRow(draftId: string): Promise<DecisionResult> {
  if (!enabled()) return "ok";
  try {
    return await db().begin(
      async (tx): Promise<DecisionResult> =>
        (await claimDraft(tx, draftId, "rejected")) ? "ok" : "gone",
    );
  } catch (error) {
    if (isMissingTable(error)) return "ok";
    throw error;
  }
}

export async function deletePlaybookRow(id: string): Promise<void> {
  if (!enabled()) return;
  try {
    await db()`delete from public.playbooks where id = ${id}`;
  } catch (error) {
    if (!isMissingTable(error)) throw error;
  }
}
