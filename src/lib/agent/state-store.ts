/**
 * Where case state is kept between restarts.
 *
 * `state.ts` holds the live objects in memory and will go on doing so — the
 * agent reads them synchronously from inside a tool call, and making that
 * path async would reach into every tool. This is the layer underneath: the
 * map is filled from Postgres once on start-up, and every change is written
 * back.
 *
 * Degrades rather than fails. With no DATABASE_URL, or before the
 * `case_state` migration has been applied to the project, every function
 * here quietly does nothing and the map behaves exactly as it did before —
 * in memory, lost on restart. That matters because the migration needs a
 * role the app does not have, so there is a window where the code is
 * deployed and the table is not.
 */

import { databaseUrl, db } from "@/lib/db/client";

import type { AgentState } from "./state";

/** Postgres's "undefined_table". Anything else is a real fault. */
const UNDEFINED_TABLE = "42P01";

/**
 * Whether the table is missing. Latched after the first failure so a missing
 * migration costs one failed query, not one per write for the life of the
 * process.
 */
let tableMissing = false;
let warned = false;

function unavailable(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code === UNDEFINED_TABLE) {
    tableMissing = true;
    if (!warned) {
      warned = true;
      console.warn(
        "[case-state] public.case_state does not exist — ticket status will " +
          "not survive a restart. Apply supabase/migrations/*_case_state.sql.",
      );
    }
    return true;
  }
  return false;
}

function enabled(): boolean {
  return Boolean(databaseUrl()) && !tableMissing;
}

/** timestamptz comes back as a Date; a string is accepted rather than trusted. */
function toIso(value: Date | string | null): string | undefined {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : String(value);
}

interface Row {
  conversation_id: string;
  mode: "auto" | "manual";
  closed_at: Date | string | null;
  state: Record<string, unknown>;
}

/**
 * Rebuild one AgentState from its row.
 *
 * `mode` and `closed_at` are columns, so they are put back on top of the
 * jsonb rather than read out of it — the columns are what the database can
 * index, and they are the version that wins if the two ever disagree.
 */
function toState(row: Row): AgentState {
  const rest = (row.state ?? {}) as Partial<AgentState>;
  return {
    title: rest.title,
    verifiedBooking: rest.verifiedBooking,
    verificationFailures: rest.verificationFailures,
    approvals: rest.approvals ?? [],
    actions: rest.actions ?? [],
    events: rest.events ?? [],
    progress: rest.progress ?? {},
    steps: rest.steps ?? [],
    phases: rest.phases ?? [],
    needsAttention: rest.needsAttention ?? false,
    attentionReason: rest.attentionReason,
    closeSuggestion: rest.closeSuggestion,
    handover: rest.handover,
    mode: row.mode,
    closedAt: toIso(row.closed_at),
  };
}

/**
 * The cases written since `since` (an `updated_at` from a previous read), or
 * every case when it is undefined, with the newest `updated_at` seen.
 *
 * Any process can write a case — a dashboard on a laptop, the webhook on
 * Vercel, a colleague's dev server on the same database — so loading once at
 * start leaves each one serving its own frozen copy. This is what the cache
 * reads to catch up: only the rows that moved, so it is cheap to ask often.
 */
export async function loadCaseStateChangedSince(
  since: Date | undefined,
): Promise<{ states: Map<string, AgentState>; latest: Date | undefined }> {
  const states = new Map<string, AgentState>();
  if (!enabled()) return { states, latest: since };

  try {
    const sql = db();
    const rows = await sql<(Row & { updated_at: Date })[]>`
      select conversation_id, mode, closed_at, state, updated_at
      from public.case_state
      ${since ? sql`where updated_at > ${since}` : sql``}
    `;
    let latest = since;
    for (const row of rows) {
      states.set(row.conversation_id, toState(row));
      if (!latest || row.updated_at > latest) latest = row.updated_at;
    }
    return { states, latest };
  } catch (error) {
    if (!unavailable(error)) {
      console.error("[case-state] could not refresh", error);
    }
    return { states, latest: since };
  }
}

/** Write one case back. Fire-and-forget: callers do not wait on durability. */
export async function saveCaseState(
  conversationId: string,
  state: AgentState,
): Promise<void> {
  if (!enabled()) return;

  // The two indexed facts go in columns; the rest travels whole.
  const { mode, closedAt, ...rest } = state;

  try {
    // Columns written out rather than built with postgres.js's object
    // helper: the helper is neat, but spelling the statement out is the
    // version anyone can check against the migration by eye.
    const sql = db();
    await sql`
      insert into public.case_state (conversation_id, mode, closed_at, state)
      values (
        ${conversationId},
        ${mode},
        ${closedAt ?? null},
        ${sql.json(rest as Record<string, unknown>)}
      )
      on conflict (conversation_id) do update set
        mode      = excluded.mode,
        closed_at = excluded.closed_at,
        state     = excluded.state
    `;
  } catch (error) {
    if (!unavailable(error)) {
      console.error(`[case-state] could not save ${conversationId}`, error);
    }
  }
}

/** Remove one case's stored state. */
export async function deleteCaseState(conversationId: string): Promise<void> {
  if (!enabled()) return;

  try {
    await db()`
      delete from public.case_state where conversation_id = ${conversationId}
    `;
  } catch (error) {
    if (!unavailable(error)) {
      console.error(`[case-state] could not delete ${conversationId}`, error);
    }
  }
}
