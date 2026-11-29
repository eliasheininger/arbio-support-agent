/**
 * What the agent is waiting on, and what it is doing.
 *
 * The conversation store holds messages. This holds the rest of a case: the
 * approvals a human still has to decide, the work already approved and under
 * way, and whether the conversation needs a person to look at it.
 *
 * Kept separate from `src/lib/conversations` on purpose. That store has a
 * Postgres implementation with migrations owned elsewhere, and a hackathon is
 * a bad place for two people to be changing one schema. The seam is narrow —
 * everything here is keyed by conversation id — so folding it in later is a
 * move, not a rewrite.
 *
 * In memory, so it is lost on restart. That is the same bargain the memory
 * conversation store makes, and it is wrong for anything deployed.
 */

import { randomUUID } from "node:crypto";

import {
  deleteCaseState,
  loadCaseStateChangedSince,
  saveCaseState,
} from "./state-store";

/**
 * `withdrawn`: the agent took the request back before anyone decided, because
 * the guest no longer needs it. Nothing had gone out, so nothing has to be
 * undone.
 */
export type ApprovalStatus = "pending" | "approved" | "declined" | "withdrawn";

export interface ApprovalFact {
  label: string;
  value: string;
}

export interface StoredApproval {
  id: string;
  conversationId: string;
  /** The tool that would run, e.g. `dispatch_vendor`. */
  action: string;
  subject: string;
  title: string;
  rationale: string;
  party?: { name: string; detail?: string; contact?: string };
  channel?: "phone" | "email";
  facts: ApprovalFact[];
  /**
   * Cannot wait for the queue: a guest locked out right now, a leak spreading.
   * Shown on the card and in the attention reason, so it is not read as
   * routine.
   */
  urgent?: boolean;
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  /** Why the agent withdrew it, in its own words. */
  withdrawnReason?: string;
}

export type ActionStatus = "in_progress" | "done" | "failed";

/**
 * Who is actually doing the work.
 *
 * The agent can send an email and read the reply. It cannot make a phone
 * call, and in this business a call is often the faster answer. So an
 * approved action is either something being handled or a job on somebody's
 * desk — and the dashboard must not draw those the same way.
 */
export type ActionExecutor = "agent" | "human";

/**
 * Who answers the guest.
 *
 *   auto    the agent replies on its own; gated actions still wait for a human
 *   manual  a person writes every message. The agent keeps reading and keeps
 *           thinking — it may still propose a gated action — but it may not
 *           speak to the guest and may not close the case.
 *
 * Held here, on the server, and not only in the dashboard. The agent runs in
 * a webhook the browser never touches, so a mode the server cannot see is a
 * mode the agent cannot obey: the operator takes the conversation, the agent
 * keeps answering anyway, and the two of them talk over each other.
 */
export type ConversationMode = "auto" | "manual";

/**
 * The agent's view that the case is finished, held back for a person.
 *
 * In manual mode closing is gated for the same reason sending is: a human has
 * the conversation. So `close_case` stops at a proposal — this — and the
 * dashboard puts the question to the operator instead of acting on it.
 */
/**
 * The agent handing the conversation to a person, and why.
 *
 * `escalate_to_human` used to return a sentence saying "a human has the
 * conversation now" and write nothing down, so nothing was true: the reason
 * and the urgency were dropped on the floor and the agent kept answering the
 * next message. For a gas leak or a break-in that is the wrong behaviour to
 * leave to a model's cooperation, so the handover is recorded here and the
 * mode switch happens in code.
 */
export interface Handover {
  /** Why the agent stepped back, in its own words. */
  reason: string;
  urgency: "urgent" | "high" | "medium" | "low";
  /** How the agent thinks the guest should be reached, when it has a view. */
  channel?: "phone" | "email";
  at: string;
  /** Set once an operator has said they have it. Keeps the card off-screen. */
  acknowledgedAt?: string;
}

export interface CloseSuggestion {
  /** What the guest confirmed, in the agent's words. Shown on the card. */
  reason: string;
  at: string;
  /**
   * Who is asking. `agent`: it thinks the guest is satisfied. `returning`: the
   * guest wrote again after a long silence, and only a person can say whether
   * the earlier case is over or still going.
   */
  kind?: "agent" | "returning";
}

export interface StoredAction {
  id: string;
  conversationId: string;
  action: string;
  /** The approval's subject — "plumber", "door code" — to match a repeat ask. */
  subject?: string;
  executor: ActionExecutor;
  channel?: "phone" | "email";
  /** The number to ring, or the address written to. */
  contact?: string;
  label: string;
  outcomeLabel?: string;
  detail?: string;
  /**
   * Who the action involves, kept whole rather than only flattened into
   * `detail`, so the dashboard can draw the name and the second line apart.
   * Absent on actions recorded before it existed; those still have `detail`.
   */
  party?: { name: string; detail?: string };
  /**
   * How this is described to the guest. Separate from `label`, which became
   * an instruction to the operator once human tasks existed — reusing one as
   * the other is how a guest gets told "Call the heating engineer for you".
   */
  guestLine?: string;
  update?: string;
  status: ActionStatus;
  startedAt: string;
  completedAt?: string;
}

/**
 * The milestones a case passes through, from HOW_WE_WORK.md: find out what is
 * wrong, tell the guest, get someone out, confirm the fix, tell the guest
 * again, close. Stored as timestamps rather than booleans so the panel can
 * say when, and so "done" can never be set twice to a different answer.
 *
 * "A case is done only when the fix is confirmed and the guest has been
 * told" — which is why closing is its own milestone and not a side effect of
 * the repair.
 */
export type ProgressKey =
  | "investigated"
  | "tenant_contacted"
  | "vendor_dispatched"
  | "repair_confirmed"
  | "followed_up"
  | "closed";

export type CaseProgress = Partial<Record<ProgressKey, string>>;

/** Something that happened to the case from outside the conversation. */
export interface CaseEvent {
  id: string;
  at: string;
  /** `vendor`, `device`, `repair`, `note`. */
  type: string;
  summary: string;
  /** Who reported it: "Haustechnik Kowalczyk", "System". */
  source?: string;
}

export type ToolStepStatus = "running" | "done" | "error";

/**
 * One tool call the agent is making or has made on this case.
 *
 * Stored with both present- and past-tense titles so the dashboard shows the
 * active wording while a tool runs and flips to the completed wording once it
 * finishes.
 */
export interface StoredToolStep {
  id: string;
  tool: string;
  runningTitle: string;
  doneTitle: string;
  description?: string;
  status: ToolStepStatus;
  startedAt: string;
  completedAt?: string;
}

export type PhaseStatus = "open" | "done";

/**
 * One stage of the case, in the agent's words: "Investigating the leak",
 * "Arranging a plumber", "Waiting for the repair".
 *
 * Replaces a fixed six-box checklist that read the same for a lockout as for
 * a leak, and whose boxes hung on flags nothing reliably set — a closed,
 * repaired case still showed "Confirm Repair" as not started. The agent names
 * the stage during its own turn (`update_progress`), and reaching the next one
 * checks off the last. At most one stage is open at a time.
 *
 * The title is display only: nothing reads it to decide anything. But it is
 * written by a model that has just read the guest, so it is cleaned and
 * capped, and the stage that would mislead an operator most — "Closed" — is
 * not the agent's to name. Only a close that actually succeeded adds it.
 */
export interface StoredPhase {
  id: string;
  title: string;
  status: PhaseStatus;
  startedAt: string;
  completedAt?: string;
  /**
   * Index into `steps` of the first tool call made during this stage.
   *
   * By position rather than by time: a lookup and the stage update after it
   * can start in the same millisecond, and a timestamp would then file the
   * lookup under the wrong stage. Steps are never trimmed, so the index holds.
   */
  fromStep: number;
  /**
   * Which issue in this conversation the stage belongs to, counting from 1.
   *
   * One WhatsApp thread can carry several: the leak gets fixed and closed,
   * and a week later the same guest writes about the Wi-Fi. A close ends an
   * issue, and the next stage the agent names starts the next one. The
   * dashboard shows only the latest issue; earlier ones stay stored, because
   * the transcript is complete, but they are not what an operator is working.
   */
  issue: number;
  /**
   * Set on the stages the system adds rather than the agent: `closed` by a
   * successful close, `reopened` by an operator reopening the case.
   */
  kind?: "closed" | "reopened";
}

export interface VerifiedBooking {
  reservationId: string;
  unitId: string;
  verifiedAt: string;
  method: "booking_id_and_name";
}

export interface AgentState {
  /** Short case title for the sidebar, set once the issue is clear. */
  title?: string;
  /** Set when a guest on an unrecognized phone verified via booking number + full name. */
  verifiedBooking?: VerifiedBooking;
  /** Failed verification attempts in this conversation, for brute-force lockout. */
  verificationFailures?: number;
  approvals: StoredApproval[];
  actions: StoredAction[];
  /** Who answers the guest. Defaults to the agent. */
  mode: ConversationMode;
  /** Set when the agent wanted to close but manual mode held it back. */
  closeSuggestion?: CloseSuggestion;
  /** Set when the agent handed the conversation to a person. */
  handover?: Handover;
  /**
   * Something here needs a person: an approval is waiting, or the agent
   * handed over. Drives the dot in the dashboard's conversation list.
   */
  needsAttention: boolean;
  attentionReason?: string;
  events: CaseEvent[];
  progress: CaseProgress;
  /** Ordered log of tool calls made by the agent on this case. */
  steps: StoredToolStep[];
  /** The stages the case has been through, oldest first. */
  phases: StoredPhase[];
  /** Set once the case is finished. Moves it to Closed in the dashboard. */
  closedAt?: string;
}

interface Store {
  byConversation: Map<string, AgentState>;
}

const GLOBAL_KEY = Symbol.for("arbio.agent.state");
type GlobalWithState = typeof globalThis & { [GLOBAL_KEY]?: Store };

function store(): Store {
  const scope = globalThis as GlobalWithState;
  scope[GLOBAL_KEY] ??= { byConversation: new Map() };
  return scope[GLOBAL_KEY];
}

/* Durability ------------------------------------------------------------- */

/**
 * Bring the map up to date with Postgres.
 *
 * Every process keeps the cases in memory, and any process can change one:
 * the webhook that ran a turn, a dashboard on someone's laptop, a colleague's
 * dev server on the same database. Loading once at start — what this used
 * to do — left each serving a frozen copy, so an approval created by another
 * process never reached the dashboard that should have shown it, and the
 * next save from the stale copy could erase it.
 *
 * So entry points await this before touching state, and it reads the rows
 * written since its last read — at most once a second, and one query shared
 * by every request that arrives meanwhile. A row replaces the copy in memory
 * unless this process has a change to it that is not saved yet, or is being
 * saved: that one is newer than the row, and replacing it would undo a live
 * decision.
 *
 * What this does not close: two processes changing the same case within a
 * second of each other still end with the later save. Everything below this
 * stays synchronous, which is what keeps the tools simple.
 */
const REFRESH_INTERVAL_MS = 1000;
let refreshing: Promise<void> | undefined;
let lastRefreshAt = 0;
let watermark: Date | undefined;

export function ensureStateLoaded(): Promise<void> {
  if (refreshing) return refreshing;
  if (Date.now() - lastRefreshAt < REFRESH_INTERVAL_MS) return Promise.resolve();
  lastRefreshAt = Date.now();
  refreshing = loadCaseStateChangedSince(watermark)
    .then(({ states, latest }) => {
      const { byConversation } = store();
      for (const [id, state] of states) {
        if (dirty.has(id) || saving.has(id)) continue;
        byConversation.set(id, heal(state));
      }
      watermark = latest;
    })
    .catch((cause) => {
      // Already logged in the store. Swallowed here so a database that is
      // down degrades to memory rather than failing every request.
      console.error("[agent-state] refresh failed", cause);
    })
    .finally(() => {
      refreshing = undefined;
    });
  return refreshing;
}

/**
 * Mark a case as changed, and write it back shortly.
 *
 * Coalesced on a timer because one operator click can touch the state three
 * or four times — decide the approval, start the action, re-derive the
 * attention flag — and that is one row, not four round trips.
 */
const dirty = new Set<string>();
/** Written to Postgres right now: the row may still be older than memory. */
const saving = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function flush(): void {
  void flushState();
}

/**
 * Write pending changes now, and wait for them. For background work that runs
 * after a response, where nothing else keeps the process alive for the timer.
 */
export async function flushState(): Promise<void> {
  clearTimeout(flushTimer);
  flushTimer = undefined;
  const ids = [...dirty];
  dirty.clear();
  await Promise.all(
    ids.map(async (id) => {
      const state = store().byConversation.get(id);
      if (!state) return;
      saving.add(id);
      try {
        await saveCaseState(id, state);
      } finally {
        saving.delete(id);
      }
    }),
  );
}

function touch(conversationId: string): void {
  dirty.add(conversationId);
  flushTimer ??= setTimeout(flush, 100);
  // Node keeps the process alive for a pending timer; this one must never be
  // the reason a serverless invocation lingers.
  flushTimer.unref?.();
}

function emptyState(): AgentState {
  return {
    approvals: [],
    actions: [],
    mode: "auto",
    needsAttention: false,
    events: [],
    progress: {},
    steps: [],
    phases: [],
  };
}

/**
 * Longer than any one tool call can take; the slowest, a web search, gives up
 * after twelve seconds.
 */
const STEP_STALE_MS = 2 * 60_000;

/**
 * Settle steps whose process died under them.
 *
 * A step is written as running before the tool starts, so a restart in
 * between leaves nobody to finish it, and the panel would spin for ever on
 * work that stopped long ago.
 */
function settleInterruptedSteps(state: AgentState): void {
  const cutoff = Date.now() - STEP_STALE_MS;
  for (const step of state.steps) {
    if (step.status !== "running" || Date.parse(step.startedAt) > cutoff) {
      continue;
    }
    step.status = "error";
    step.description = "Interrupted before it finished";
    step.completedAt = step.startedAt;
  }
}

/**
 * Fills in anything a stored state is missing.
 *
 * This map lives on `globalThis` so it survives a hot reload — and a deploy of
 * a process that keeps serving. That is the point of it, but it means a state
 * written by an older build has an older shape: a case that started before
 * `progress` existed came back as an object with no `progress` at all, and the
 * next `markProgress` threw inside the turn. The tenant got the canned
 * acknowledgement and the only clue was a server-console line.
 *
 * So no reader assumes the shape it stored. Cheap, and it keeps cases that are
 * mid-flight working across a change rather than stranding exactly the
 * conversations that have history.
 */
function heal(state: AgentState): AgentState {
  state.approvals ??= [];
  state.actions ??= [];
  state.events ??= [];
  state.progress ??= {};
  state.steps ??= [];
  state.phases ??= [];
  for (const phase of state.phases) {
    phase.issue ??= 1;
    phase.fromStep ??= 0;
  }
  state.needsAttention ??= false;
  state.mode ??= "auto";
  settleInterruptedSteps(state);
  return state;
}

/**
 * Recompute whether a person still owes this case anything.
 *
 * A pending approval, or a job on somebody's desk. Derived rather than
 * tracked, because every path that can clear the flag has to agree on what
 * clearing it means — and the one path that disagreed is how a conversation
 * handed back to the agent sat in "Need Attention" with nothing to attend to.
 */
function recomputeAttention(state: AgentState): void {
  const openApproval = state.approvals.some((a) => a.status === "pending");
  const openTask = state.actions.some(
    (a) => a.executor === "human" && a.status === "in_progress",
  );
  // An unanswered close question is a person's to answer too. Without it, any
  // recompute — an approval decided, a task done — dropped the flag while
  // the card was still waiting.
  const openQuestion = Boolean(state.closeSuggestion);
  state.needsAttention = openApproval || openTask || openQuestion;
  if (!state.needsAttention) state.attentionReason = undefined;
}

function stateFor(conversationId: string): AgentState {
  const { byConversation } = store();
  const existing = byConversation.get(conversationId);
  if (existing) return heal(existing);

  const state = emptyState();
  byConversation.set(conversationId, state);
  return state;
}

/** Read-only view. Returns an empty state rather than undefined. */
export function getAgentState(conversationId: string): AgentState {
  const existing = store().byConversation.get(conversationId);
  return existing ? heal(existing) : emptyState();
}

export function createApproval(input: {
  conversationId: string;
  action: string;
  subject: string;
  title: string;
  rationale: string;
  party?: { name: string; detail?: string; contact?: string };
  channel?: "phone" | "email";
  facts: ApprovalFact[];
  urgent?: boolean;
}): StoredApproval {
  const state = stateFor(input.conversationId);

  // One pending approval per action at a time. A guest who writes three times
  // about the same leak should not produce three identical plumber cards. The
  // run loop already turns a repeat into a note for the model (see
  // `findOpenRequest`); this is the backstop.
  const duplicate = state.approvals.find(
    (approval) =>
      approval.status === "pending" && approval.action === input.action,
  );
  if (duplicate) {
    if (input.urgent && !duplicate.urgent) {
      duplicate.urgent = true;
      state.attentionReason = `Urgent: ${duplicate.title}`;
      touch(input.conversationId);
    }
    return duplicate;
  }

  const approval: StoredApproval = {
    ...input,
    id: randomUUID(),
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  state.approvals.push(approval);
  state.needsAttention = true;
  state.attentionReason = input.urgent ? `Urgent: ${input.title}` : input.title;
  touch(input.conversationId);
  return approval;
}

function sameSubject(a: string | undefined, b: string | undefined): boolean {
  // An action stored before subjects were kept has none: treat it as the same
  // request, because asking a person twice is the worse mistake.
  if (!a || !b) return true;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * A request like this one that is already open on the case.
 *
 * Either still waiting for a person to decide, or approved and being carried
 * out. The model does not see its own earlier turns' tool calls, so without
 * this it asks again — and once a request has been approved the pending-only
 * check in `createApproval` lets the repeat through, which is how one dirty
 * flat produced two calls to the same cleaner.
 */
export function findOpenRequest(
  conversationId: string,
  action: string,
  subject?: string,
):
  | { kind: "pending"; approval: StoredApproval }
  | { kind: "in_progress"; action: StoredAction }
  | undefined {
  const state = stateFor(conversationId);
  const approval = state.approvals.find(
    (candidate) =>
      candidate.status === "pending" &&
      candidate.action === action &&
      sameSubject(candidate.subject, subject),
  );
  if (approval) return { kind: "pending", approval };
  const running = state.actions.find(
    (candidate) =>
      candidate.status === "in_progress" &&
      candidate.action === action &&
      sameSubject(candidate.subject, subject),
  );
  if (running) return { kind: "in_progress", action: running };
  return undefined;
}

/**
 * Take a request back before anyone has decided on it.
 *
 * For a guest who says the problem went away. Nothing was sent anywhere while
 * the request waited, so withdrawing it is safe and needs nobody; it only
 * clears the card. Returns undefined when there is nothing pending to take
 * back.
 */
export function withdrawApproval(
  conversationId: string,
  approvalId: string,
  reason: string,
): StoredApproval | undefined {
  const state = stateFor(conversationId);
  const approval = state.approvals.find(
    (candidate) => candidate.id === approvalId,
  );
  if (!approval || approval.status !== "pending") return undefined;
  approval.status = "withdrawn";
  approval.decidedAt = new Date().toISOString();
  approval.withdrawnReason = reason;
  recomputeAttention(state);
  touch(conversationId);
  return approval;
}

/**
 * What is already open or decided on this case, for the agent to read.
 *
 * The model sees the messages but not its own earlier tool calls, so it
 * cannot otherwise tell that it already asked for a plumber, that the
 * request was approved, or that a person is on it. Plain lines, newest
 * last, with the ids `withdraw_request` takes.
 */
export function caseRecordFor(conversationId: string): string | undefined {
  const state = stateFor(conversationId);
  const lines: string[] = [];
  for (const approval of state.approvals) {
    const status =
      approval.status === "pending"
        ? "waiting for a person to decide"
        : approval.status === "approved"
          ? "approved"
          : approval.status === "declined"
            ? "declined by a person"
            : "withdrawn";
    lines.push(
      `- Request ${approval.id}: ${approval.action} (${approval.subject}) — ${status}${approval.urgent ? ", urgent" : ""}`,
    );
  }
  for (const action of state.actions) {
    const status =
      action.status === "in_progress"
        ? action.executor === "human"
          ? "a person is doing this now"
          : "under way"
        : action.status === "done"
          ? `done${action.update ? `: ${action.update}` : ""}`
          : `failed${action.update ? `: ${action.update}` : ""}`;
    lines.push(`- Action ${action.id}: ${action.label} — ${status}`);
  }
  if (state.handover && !state.handover.acknowledgedAt) {
    lines.push(`- Handed to a person (${state.handover.urgency}), not yet picked up`);
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}

export function findApproval(id: string): StoredApproval | undefined {
  for (const state of store().byConversation.values()) {
    const match = state.approvals.find((approval) => approval.id === id);
    if (match) return match;
  }
  return undefined;
}

/**
 * Record a decision. Approving starts the work; declining does not.
 *
 * Returns the action that was started, if any, so the caller can tell the
 * guest what is happening.
 */
export function decideApproval(
  id: string,
  decision: "approved" | "declined",
): { approval: StoredApproval; action?: StoredAction } | undefined {
  const approval = findApproval(id);
  if (!approval || approval.status !== "pending") return undefined;

  approval.status = decision;
  approval.decidedAt = new Date().toISOString();

  const state = stateFor(approval.conversationId);
  recomputeAttention(state);

  if (decision === "declined") {
    touch(approval.conversationId);
    return { approval };
  }

  const subject = approval.subject.toLowerCase();
  // A call is work for a person, and so is anything the agent has no way to
  // carry out: it cannot change a booking, pay a refund or move a guest —
  // there is no write access to any of those. Given to the agent, an
  // approved late check-out sat "in progress" forever, the guest was told it
  // would be confirmed and never was, and the case could not close.
  const executor: ActionExecutor =
    approval.channel === "phone" || !AGENT_CARRIES_OUT.has(approval.action)
      ? "human"
      : "agent";
  const labels = labelFor(approval.action, subject, executor);
  const action: StoredAction = {
    id: randomUUID(),
    conversationId: approval.conversationId,
    action: approval.action,
    subject: approval.subject,
    executor,
    channel: approval.channel,
    contact: approval.party?.contact,
    label: labels.running,
    outcomeLabel: labels.done,
    guestLine: labels.guest,
    detail: approval.party
      ? [approval.party.name, approval.party.detail].filter(Boolean).join(" · ")
      : undefined,
    party: approval.party
      ? { name: approval.party.name, detail: approval.party.detail }
      : undefined,
    status: "in_progress",
    startedAt: new Date().toISOString(),
  };
  state.actions.push(action);

  // Approving a call does not take it off the operator's plate — it puts it
  // on. The conversation stays flagged until somebody has actually rung.
  if (executor === "human") {
    state.needsAttention = true;
    state.attentionReason = labels.running;
  }

  touch(approval.conversationId);
  return { approval, action };
}

/**
 * Approved actions the agent can finish itself: an access code it sends once
 * a person has said yes, and an email to a vendor. Everything else needs a
 * person, see `decideApproval`.
 */
const AGENT_CARRIES_OUT = new Set(["request_access_code", "dispatch_vendor"]);

/** What the guest is told. Describes, never instructs, and promises nothing. */
function guestLineFor(action: string, subject: string): string {
  switch (action) {
    case "dispatch_vendor":
      return `We are arranging a ${subject} for you`;
    case "offer_compensation":
      return `We are arranging the ${subject}`;
    case "request_access_code":
      return `We are sending you the ${subject}`;
    case "offer_move":
      return "We are arranging another apartment for you";
    case "change_booking":
      return `We are arranging the ${subject}`;
    case "contact_owner":
      return "We are speaking to the owner";
    default:
      return "We are working on this";
  }
}

/** Plain wording per tool, rather than one phrase bent to fit all of them. */
function labelFor(
  action: string,
  subject: string,
  executor: ActionExecutor,
): { running: string; done: string; guest: string } {
  const guest = guestLineFor(action, subject);

  // A human task reads as an instruction, not a status: "Call the plumber"
  // tells an operator what to do, where "Contacting plumber" tells them to
  // wait for something nobody is doing.
  if (executor === "human") {
    switch (action) {
      case "dispatch_vendor":
        return {
          running: `Call the ${subject}`,
          done: `Called the ${subject}`,
          guest,
        };
      case "contact_owner":
        return { running: "Call the owner", done: "Called the owner", guest };
      case "request_access_code":
        return {
          running: `Send the ${subject}`,
          done: `Sent the ${subject}`,
          guest,
        };
      case "change_booking":
        return {
          running: `Arrange the ${subject}`,
          done: `Arranged the ${subject}`,
          guest,
        };
      case "offer_compensation":
        return {
          running: `Pay the ${subject}`,
          done: `Paid the ${subject}`,
          guest,
        };
      case "offer_move":
        return { running: "Arrange the move", done: "Arranged the move", guest };
      default:
        return {
          running: `Handle the ${subject}`,
          done: `${subject} handled`,
          guest,
        };
    }
  }

  switch (action) {
    case "dispatch_vendor":
      return {
        running: `Emailed ${subject}`,
        done: `Contacted ${subject}`,
        guest,
      };
    case "offer_compensation":
      return {
        running: `Arranging ${subject}`,
        done: `${subject} arranged`,
        guest,
      };
    case "request_access_code":
      return {
        running: `Sending the ${subject}`,
        done: `Sent the ${subject}`,
        guest,
      };
    case "offer_move":
      return { running: "Arranging a move", done: "Move arranged", guest };
    case "change_booking":
      return {
        running: `Arranging a ${subject}`,
        done: `${subject} arranged`,
        guest,
      };
    case "contact_owner":
      return { running: "Emailed the owner", done: "Owner replied", guest };
    default:
      return {
        running: `Working on ${subject}`,
        done: `${subject} done`,
        guest,
      };
  }
}

export function findAction(id: string): StoredAction | undefined {
  for (const state of store().byConversation.values()) {
    const match = state.actions.find((action) => action.id === id);
    if (match) return match;
  }
  return undefined;
}

export function completeAction(
  id: string,
  update: string,
  status: ActionStatus = "done",
): StoredAction | undefined {
  for (const state of store().byConversation.values()) {
    const action = state.actions.find((candidate) => candidate.id === id);
    if (!action) continue;
    action.status = status;
    action.update = update;
    action.completedAt = new Date().toISOString();

    recomputeAttention(state);
    touch(action.conversationId);
    return action;
  }
  return undefined;
}

/**
 * A person takes over work the agent was waiting on.
 *
 * An agent action is waiting for something outside the system: a vendor
 * replying to an email. That has two honest endings — the reply arrives, or
 * it does not. Without this there was only the first, so an email nobody
 * answered sat in the panel pulsing forever with no control on it, which is
 * not a state anybody can clear.
 *
 * Taking it over moves the job to a person. Because "Needs you" is derived
 * from the executor, the task moves itself into that list and grows the
 * outcome box, exactly like a phone job.
 */
export function takeOverAction(id: string): StoredAction | undefined {
  for (const state of store().byConversation.values()) {
    const action = state.actions.find((candidate) => candidate.id === id);
    if (!action) continue;
    if (action.status !== "in_progress") return action;
    action.executor = "human";
    state.needsAttention = true;
    state.attentionReason ??= `Taken over: ${action.label}`;
    touch(action.conversationId);
    return action;
  }
  return undefined;
}

/**
 * An approved action turned out to need a person after all.
 *
 * Not the same as failing. A failed action is settled, and settled work drops
 * out of "Need Attention" — which is how a guest at a locked door, with an
 * approval granted and no code on file, ended up owed nothing by anybody.
 */
export function handActionToPerson(
  id: string,
  subject: string,
  reason: string,
): StoredAction | undefined {
  const action = takeOverAction(id);
  if (!action || action.status !== "in_progress") return action;
  const labels = labelFor(action.action, subject.toLowerCase(), "human");
  action.label = labels.running;
  action.outcomeLabel = labels.done;
  action.update = reason;
  const state = stateFor(action.conversationId);
  state.needsAttention = true;
  state.attentionReason = labels.running;
  touch(action.conversationId);
  return action;
}

/**
 * The open action an inbound event is the answer to.
 *
 * A vendor replying to "can you come today?" is the end of that action, not a
 * new fact beside it. Matched on the tool that started the work, newest
 * first, so a case with two dispatches closes the one still waiting.
 */
export function openActionFor(
  conversationId: string,
  actionType: string,
): StoredAction | undefined {
  const state = getAgentState(conversationId);
  return state.actions
    .filter(
      (action) =>
        action.action === actionType && action.status === "in_progress",
    )
    .at(-1);
}

/**
 * The agent hands the conversation over, and stops being able to answer it.
 *
 * The mode switch is the point. The agent tells the guest a colleague is
 * taking over; if that only became true when somebody noticed a card and
 * clicked a button, the handover would be as fast as somebody noticing a
 * card. So it happens here, in code, in the same breath as the record.
 *
 * The one thing it must not do is silence the turn it was called in — that
 * turn's reply is the message telling the guest to ring 112. `inbound.ts`
 * sends an escalating turn's reply before the manual gate applies.
 */
export function recordHandover(input: {
  conversationId: string;
  reason: string;
  urgency: Handover["urgency"];
  channel?: "phone" | "email";
}): Handover {
  const state = stateFor(input.conversationId);
  const handover: Handover = {
    reason: input.reason,
    urgency: input.urgency,
    channel: input.channel,
    at: new Date().toISOString(),
  };
  state.handover = handover;
  state.mode = "manual";
  // A case the agent is escalating is not a finished one, whatever anybody
  // decided earlier. Without this an emergency on a closed conversation
  // stays filed under Closed, because closed outranks needs-attention in
  // the dashboard's bucketing — which is exactly backwards here.
  state.closedAt = undefined;
  delete state.progress.closed;
  state.needsAttention = true;
  state.attentionReason = input.reason || "Agent handed over to a human";
  // An agent that has stepped back has no business proposing the case is
  // finished; whatever it thought before, a person decides now.
  state.closeSuggestion = undefined;
  touch(input.conversationId);
  return handover;
}

/**
 * An operator says they have it.
 *
 * The conversation stays theirs — this only takes the card down. Clearing
 * the record instead would lose why the agent stepped back, which is the
 * part worth keeping.
 */
export function acknowledgeHandover(conversationId: string): void {
  const state = stateFor(conversationId);
  if (!state.handover) return;
  state.handover.acknowledgedAt ??= new Date().toISOString();
  recomputeAttention(state);
  touch(conversationId);
}

/** The agent handed over, or something needs a person for another reason. */
export function flagForAttention(conversationId: string, reason: string): void {
  const state = stateFor(conversationId);
  state.needsAttention = true;
  state.attentionReason = reason;
  touch(conversationId);
}

/** First write wins: a milestone records when it happened, not how often. */
export function markProgress(conversationId: string, key: ProgressKey): void {
  const state = stateFor(conversationId);
  state.progress[key] ??= new Date().toISOString();
  touch(conversationId);
}

export function recordEvent(
  conversationId: string,
  event: { type: string; summary: string; source?: string },
): CaseEvent {
  const state = stateFor(conversationId);
  const entry: CaseEvent = {
    ...event,
    id: randomUUID(),
    at: new Date().toISOString(),
  };
  state.events.push(entry);
  touch(conversationId);
  return entry;
}

export function startToolStep(
  conversationId: string,
  input: {
    tool: string;
    runningTitle: string;
    doneTitle: string;
    description?: string;
  },
): StoredToolStep {
  const state = stateFor(conversationId);
  const step: StoredToolStep = {
    id: randomUUID(),
    tool: input.tool,
    runningTitle: input.runningTitle,
    doneTitle: input.doneTitle,
    description: input.description,
    status: "running",
    startedAt: new Date().toISOString(),
  };
  // Never trimmed: the transcript is complete, or an operator is left guessing
  // about exactly the long cases that need explaining.
  state.steps.push(step);
  touch(conversationId);
  return step;
}

export function finishToolStep(
  conversationId: string,
  stepId: string,
  update: {
    doneTitle?: string;
    description?: string;
    status?: "done" | "error";
  },
): void {
  const state = stateFor(conversationId);
  const step = state.steps.find((candidate) => candidate.id === stepId);
  if (!step) return;
  if (update.doneTitle) step.doneTitle = update.doneTitle;
  step.description = update.description;
  step.status = update.status ?? "done";
  step.completedAt = new Date().toISOString();
  touch(conversationId);
}

/* Stages ------------------------------------------------------------------ */

/** Room for "Waiting for the plumber to confirm a time", and no more. */
export const PHASE_TITLE_MAX = 60;

/**
 * Words that would make a stage read as the end of the case.
 *
 * Ending it is `close_case`'s job, and `close_case` first checks that nobody
 * still owes the guest anything. A stage the agent titled "Resolved" would
 * show the case as finished without that check ever running.
 */
const CLOSING_WORDS = /\b(clos(e|ed|es|ing)|resolved)\b/i;

export type PhaseUpdate =
  | {
      ok: true;
      /** False when the agent named the stage the case was already at. */
      changed: boolean;
      current: StoredPhase;
      /** The stage this one checked off, if there was one. */
      previous?: StoredPhase;
    }
  | { ok: false; reason: string };

/** One line, no control characters, capped. */
function cleanPhaseTitle(raw: string): string {
  const flat = raw
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= PHASE_TITLE_MAX) return flat;
  return `${flat.slice(0, PHASE_TITLE_MAX - 1).trimEnd()}…`;
}

const ARTICLES = new Set(["a", "an", "the"]);

/**
 * Whether two stage names mean the same stage.
 *
 * The agent names stages in its own words and does not always repeat them
 * exactly: "Investigating heating issue" on one turn, "Investigating the
 * heating issue" on the next. Compared as written, the second checks off the
 * first and opens a copy of it, and Progress lists the same step twice.
 *
 * So case, spacing, punctuation and English articles are ignored — and
 * nothing else. Stages that differ by a real word ("Waiting for the
 * engineer", "Waiting for the guest") are different stages, and a looser
 * match would merge them and lose the step the case actually took.
 *
 * Only for comparing: the stored title stays as the agent wrote it.
 */
function samePhase(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const key = (title: string) =>
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, " ")
      .split(/\s+/)
      .filter((word) => word && !ARTICLES.has(word))
      .join(" ");
  // A name of nothing but articles or punctuation has no key, and two empty
  // keys would make any two such names one stage.
  const keyA = key(a);
  return keyA !== "" && keyA === key(b);
}

function finishOpenPhase(state: AgentState, at: string): StoredPhase | undefined {
  const open = state.phases.find((phase) => phase.status === "open");
  if (open) {
    open.status = "done";
    open.completedAt = at;
  }
  return open;
}

/**
 * Append a stage, in the current issue unless told otherwise.
 *
 * The first stage a case ever gets owns every call before it: the lookups the
 * agent made before it got round to naming one were part of that stage.
 */
function addPhase(
  state: AgentState,
  phase: Pick<StoredPhase, "title" | "status" | "startedAt" | "completedAt" | "kind"> &
    Partial<Pick<StoredPhase, "fromStep" | "issue">>,
): StoredPhase {
  const last = state.phases.at(-1);
  const entry: StoredPhase = {
    id: randomUUID(),
    ...phase,
    fromStep: phase.fromStep ?? (last ? state.steps.length : 0),
    issue: phase.issue ?? last?.issue ?? 1,
  };
  state.phases.push(entry);
  return entry;
}

/**
 * The latest issue in the conversation: the one the dashboard shows.
 * `toCasePhases` repeats this one line, since it runs in the browser.
 */
function currentIssue(phases: StoredPhase[]): number {
  return phases.at(-1)?.issue ?? 1;
}

/**
 * Move the case to the stage the agent names.
 *
 * Naming the stage the case is already at changes nothing, so a repeat costs
 * the panel no duplicate row — including a repeat in slightly different
 * words (see `samePhase`).
 *
 * Naming one on a closed case starts a new issue. The guest has come back
 * with something to do, and a case that is being worked does not belong in
 * Closed, so it reopens — which puts it back in front of an operator, the
 * opposite of anything a gate is for. A guest who only writes "thanks again"
 * gets a reply and no stage, and the case stays closed.
 */
export function advancePhase(
  conversationId: string,
  rawTitle: string,
): PhaseUpdate {
  const title = cleanPhaseTitle(rawTitle);
  if (!title) return { ok: false, reason: "The stage needs a name." };
  if (CLOSING_WORDS.test(title)) {
    return {
      ok: false,
      reason:
        "Closing is not a stage to name. When the guest confirms it is fixed, call close_case: it checks nothing is still open and adds the final step itself.",
    };
  }

  const state = stateFor(conversationId);
  const now = new Date().toISOString();

  // The last issue has ended when the case is closed — or when its last
  // stage is still the close although something has reopened the case since.
  // An escalation does that: `recordHandover` clears the close so an
  // emergency cannot stay filed under Closed, but names nothing, and the
  // stage the agent then names starts a new issue, not more of the old one.
  // An operator's reopen is the other way round on purpose: it adds a
  // "Reopened" stage, so the close is no longer last and the issue goes on.
  const ended = state.phases.at(-1)?.kind === "closed";
  if (state.closedAt || ended) {
    // Everything after the close belongs to the new issue, including the
    // calls this turn made before it named the stage.
    const closed = state.phases.findLast((phase) => phase.kind === "closed");
    if (state.closedAt) {
      state.closedAt = undefined;
      delete state.progress.closed;
      // The agent's own "is this done?" is answered by the new issue. The
      // returning-guest question is not: it is asked because of this message.
      if (state.closeSuggestion?.kind !== "returning") {
        state.closeSuggestion = undefined;
      }
      // Only when this is what reopens the case. After an escalation the
      // attention flag is the handover's, and recomputing it from approvals
      // and tasks alone would take an emergency out of Need Attention.
      recomputeAttention(state);
    }
    const next = addPhase(state, {
      title,
      status: "open",
      startedAt: now,
      fromStep: closed?.fromStep ?? state.steps.length,
      issue: currentIssue(state.phases) + 1,
    });
    touch(conversationId);
    return { ok: true, changed: true, current: next };
  }

  const current = state.phases.find((phase) => phase.status === "open");
  if (current && samePhase(current.title, title)) {
    return { ok: true, changed: false, current };
  }

  const previous = finishOpenPhase(state, now);
  const next = addPhase(state, { title, status: "open", startedAt: now });
  touch(conversationId);
  return { ok: true, changed: true, current: next, previous };
}

/* Mode -------------------------------------------------------------------- */

export function getMode(conversationId: string): ConversationMode {
  return getAgentState(conversationId).mode;
}

/**
 * Hand the conversation to a person, or give it back to the agent.
 *
 * Handing back withdraws any open close suggestion: the question "shall I
 * close this?" was addressed to whoever was holding the conversation, and
 * once the agent has it again there is nobody being asked.
 */
export function setMode(
  conversationId: string,
  mode: ConversationMode,
): AgentState {
  const state = stateFor(conversationId);
  state.mode = mode;
  if (mode === "auto") {
    state.closeSuggestion = undefined;
    // Giving the conversation back is the answer to "the agent stepped
    // back": whatever it stepped back from, an operator has judged it safe
    // to hand on. Leaving the card up would ask a question already answered.
    state.handover = undefined;
    // The agent is answering again, so anything that needed a person only
    // because a person was holding the conversation no longer does. Without
    // this the case stays in "Need Attention" reading "Agent thinks this one
    // is done" — about a question nobody is being asked any more.
    recomputeAttention(state);
  }
  touch(conversationId);
  return state;
}

/* Closing ----------------------------------------------------------------- */

/**
 * What still owes a person, if anything.
 *
 * The one rule behind both closing and proposing to close: a closed case with
 * an uncalled plumber on it is how a guest ends up forgotten.
 */
function unfinishedWork(state: AgentState): string | undefined {
  if (state.approvals.some((a) => a.status === "pending")) {
    return "an approval is still waiting";
  }
  if (state.actions.some((a) => a.status === "in_progress")) {
    return "an action is still open";
  }
  return undefined;
}

/**
 * Close the case.
 *
 * Refused while a person still owes something. The refusal reads the same to
 * the agent and to an operator, because the reason is the same.
 */
export function closeCase(
  conversationId: string,
): { closed: true } | { closed: false; reason: string } {
  const state = stateFor(conversationId);
  const blocked = unfinishedWork(state);
  if (blocked) return { closed: false, reason: blocked };
  const wasOpen = !state.closedAt;
  state.closedAt = new Date().toISOString();
  state.progress.closed ??= state.closedAt;
  // Closing is the last stage of an issue, and the only one the agent cannot
  // name: it is added here, after the check above, whether the agent or an
  // operator closed. Always — even on a case the agent never named a stage
  // on — because it is also the line the next issue starts after.
  if (wasOpen) {
    finishOpenPhase(state, state.closedAt);
    addPhase(state, {
      title: "Closed",
      status: "done",
      startedAt: state.closedAt,
      completedAt: state.closedAt,
      kind: "closed",
    });
  }
  state.closeSuggestion = undefined;
  state.needsAttention = false;
  state.attentionReason = undefined;
  touch(conversationId);
  return { closed: true };
}

/**
 * The agent asks to close, rather than closing.
 *
 * What `close_case` does instead while a person has the conversation. Subject
 * to the same refusal as closing itself — there is no point asking an
 * operator a question the answer to which would be rejected.
 */
export function suggestClose(
  conversationId: string,
  reason: string,
): { suggested: true } | { suggested: false; reason: string } {
  const state = stateFor(conversationId);
  const blocked = unfinishedWork(state);
  if (blocked) return { suggested: false, reason: blocked };
  state.closeSuggestion = { reason, at: new Date().toISOString() };
  state.needsAttention = true;
  state.attentionReason = "Agent thinks this one is done";
  touch(conversationId);
  return { suggested: true };
}

/**
 * Put a closed case back in play.
 *
 * The transcript is untouched — only the closed stamp goes, which is what
 * moves it out of the Closed bucket. Closing is a judgement, and judgements
 * get made again when a guest writes back about the same thing.
 */
export function reopenCase(conversationId: string): void {
  const state = stateFor(conversationId);
  const wasClosed = Boolean(state.closedAt);
  state.closedAt = undefined;
  delete state.progress.closed;
  // An operator reopening says the close was premature, so this is the same
  // issue, not a new one: "Closed" stays in the list because it happened,
  // and an open "Reopened" stage goes after it until the agent's next turn
  // names the real stage and checks this one off.
  if (wasClosed) {
    addPhase(state, {
      title: "Reopened",
      status: "open",
      startedAt: new Date().toISOString(),
      kind: "reopened",
    });
  }
  recomputeAttention(state);
  touch(conversationId);
}

/** The operator says "not yet". The case stays open and stays theirs. */
/**
 * The guest wrote again after a long silence: ask a person about the case.
 *
 * After a day or more, a new message is as likely to be a fresh problem — or
 * a "thanks, all fine" — as more of the old one, and the agent carrying on
 * as if nothing happened leaves nobody deciding. So the case goes to Need
 * Attention with the close question on it: close the ticket, or keep it
 * open. The agent still answers the guest meanwhile.
 *
 * When work is still open the case is not over by definition, so there is
 * nothing to ask; it is flagged with the reason instead.
 */
export function askAfterSilence(
  conversationId: string,
  quietFor: string,
): void {
  const state = stateFor(conversationId);
  const reason = `The guest wrote again after ${quietFor} without a message.`;
  if (unfinishedWork(state)) {
    state.needsAttention = true;
    state.attentionReason = `Guest wrote again after ${quietFor}`;
    touch(conversationId);
    return;
  }
  state.closeSuggestion = {
    reason: `${reason} Is the earlier case finished?`,
    at: new Date().toISOString(),
    kind: "returning",
  };
  state.needsAttention = true;
  state.attentionReason = `Guest wrote again after ${quietFor}`;
  touch(conversationId);
}

export function dismissCloseSuggestion(conversationId: string): void {
  const state = stateFor(conversationId);
  state.closeSuggestion = undefined;
  recomputeAttention(state);
  touch(conversationId);
}

export async function deleteAgentState(conversationId: string): Promise<void> {
  dirty.delete(conversationId);
  store().byConversation.delete(conversationId);
  await deleteCaseState(conversationId);
}

/* Booking verification (alternate phone numbers) -------------------------- */

/** Maximum failed booking-verification attempts before locking out in code. */
export const MAX_VERIFICATION_ATTEMPTS = 3;

export function getVerifiedBooking(
  conversationId: string,
): VerifiedBooking | undefined {
  return getAgentState(conversationId).verifiedBooking;
}

export function isVerificationLocked(conversationId: string): boolean {
  return (
    (getAgentState(conversationId).verificationFailures ?? 0) >=
    MAX_VERIFICATION_ATTEMPTS
  );
}

export function recordVerifiedBooking(
  conversationId: string,
  input: { reservationId: string; unitId: string },
): VerifiedBooking {
  const state = stateFor(conversationId);
  const verified: VerifiedBooking = {
    reservationId: input.reservationId,
    unitId: input.unitId,
    verifiedAt: new Date().toISOString(),
    method: "booking_id_and_name",
  };
  state.verifiedBooking = verified;
  state.verificationFailures = 0;
  touch(conversationId);
  return verified;
}

export function recordVerificationFailure(conversationId: string): {
  attempts: number;
  remaining: number;
  locked: boolean;
} {
  const state = stateFor(conversationId);
  const attempts = (state.verificationFailures ?? 0) + 1;
  state.verificationFailures = attempts;
  const remaining = Math.max(0, MAX_VERIFICATION_ATTEMPTS - attempts);
  const locked = attempts >= MAX_VERIFICATION_ATTEMPTS;
  touch(conversationId);
  return { attempts, remaining, locked };
}

/** Set the sidebar title once the conversation has enough context. */
export function setConversationTitle(
  conversationId: string,
  title: string,
): void {
  const state = stateFor(conversationId);
  state.title = title;
  touch(conversationId);
}

/** Clear the sidebar title so it can be regenerated on a fresh case. */
export function clearConversationTitle(conversationId: string): void {
  const state = stateFor(conversationId);
  if (state.title === undefined) return;
  state.title = undefined;
  touch(conversationId);
}

export function clearAgentState(): void {
  dirty.clear();
  store().byConversation.clear();
}
