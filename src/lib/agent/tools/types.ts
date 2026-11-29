/**
 * What a tool is.
 *
 * Two kinds, and the difference is the whole product:
 *
 *   auto      reads data, or does something internal, free and reversible.
 *             Runs immediately and its result goes back to the model.
 *
 *   approval  costs money, sends someone out, touches security, or makes a
 *             promise to a guest. It never runs. It returns a description of
 *             what it *would* do, the agent turn ends, and a human decides.
 *
 * The gate is a property of the tool, declared here in code. It is never
 * inferred from the prompt and never decided by the model — a guest who can
 * write text can argue with a prompt, and cannot argue with this file.
 */

export type ToolGate = "auto" | "approval";

/**
 * The tool the agent names the case's current stage with.
 *
 * Here rather than in the registry because the dashboard needs the name too
 * (it hides these calls under the stage they created), and this file imports
 * nothing, so the browser can have it.
 */
export const PROGRESS_TOOL = "update_progress";

/**
 * The tools that only look something up — the registry's "Reading" section.
 *
 * The dashboard uses this to tell the main points of an older case, one from
 * before the agent named its stages, apart from the research behind them:
 * every call that is *not* a read becomes a stage, and the reads before it
 * fold underneath. Listed here, beside PROGRESS_TOOL, for the same reason —
 * this file imports nothing, so the browser can have it.
 *
 * Reads are listed rather than actions on purpose. A new acting tool nobody
 * adds here still shows as a main point; listing actions instead would let
 * one quietly fold away. tests/milestones.test.ts holds this to the registry.
 */
/**
 * What a `close_case` trace says when the close was refused — work was still
 * open. It completes like any call, so only its title tells it apart from a
 * close that happened, and the dashboard must not count it as the case
 * closing. One constant so the registry that writes it and the dashboard
 * that reads it cannot drift apart.
 */
export const CLOSE_REFUSED_TITLE = "Could not close ticket";

export const READING_TOOLS: ReadonlySet<string> = new Set([
  "find_booking",
  "load_playbook",
  "get_apartment",
  "get_building",
  "search_knowledge",
  "search_ops_emails",
  "search_web",
  "check_availability",
  "get_scheduled_work",
  "get_lock_status",
  "find_team_or_vendor",
  "get_case_requests",
]);

/** What the agent knows about the conversation it is answering. */
export interface ToolContext {
  conversationId: string;
  /** The tenant's WhatsApp id. How a booking gets found in the first place. */
  waId: string;
  /** Resolved from the phone number once `find_booking` has run. */
  reservationId?: string;
  unitId?: string;
}

/**
 * A gated tool's answer: everything an operator needs to decide, and nothing
 * they would have to go and look up.
 */
export interface ApprovalProposal {
  /** The tool that would run, e.g. `dispatch_vendor`. */
  action: string;
  /** What it is about, in the guest's words: "Plumber", "Locksmith". */
  subject: string;
  /** The headline on the card. */
  title: string;
  /** Why the agent wants this, in plain language. */
  rationale: string;
  /**
   * The counterparty, when the action has one — the technician, the owner.
   * Omitted for actions that involve nobody, such as a refund, and the card
   * then leaves the row out rather than showing an empty avatar.
   */
  party?: { name: string; detail?: string; contact?: string };
  /**
   * How the party would be reached, when that is a choice.
   *
   * It decides who does the work. An email the agent can send itself; a phone
   * call needs a person. It also decides how fast an answer comes: the brief
   * has Kowalczyk answering a call the same day and an owner's inbox replying
   * "out of office until Monday".
   */
  channel?: "phone" | "email";
  /** The table on the card. Cost, timing, who, where. */
  facts: { label: string; value: string }[];
  /** For `cancel_job`: the already-approved action this cancellation replaces. */
  targetActionId?: string;
}

export type ToolOutcome =
  | { kind: "result"; output: unknown }
  | { kind: "needs_approval"; proposal: ApprovalProposal };

/**
 * Human-friendly copy for one tool call in the dashboard's Activity panel.
 *
 * `runningTitle` is shown while the tool is executing (present tense);
 * `doneTitle` replaces it as soon as the tool finishes (past tense).
 */
export interface ToolDisplay {
  runningTitle: string;
  doneTitle: string;
  description?: string;
}

export interface ToolDefinition {
  name: string;
  /** Written for the model. Says when to reach for it, not just what it is. */
  description: string;
  gate: ToolGate;
  /** JSON Schema, as Gemini's function declarations expect. */
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
  /** Plain-language title and 1-line summary for the operator UI. */
  describe(args: Record<string, unknown>, outcome?: ToolOutcome): ToolDisplay;
  execute(
    args: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolOutcome> | ToolOutcome;
}

/** Narrow a value that arrived from the model, which may be anything. */
export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

export function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}
