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

import { deleteCaseState, loadAllCaseState, saveCaseState } from "./state-store";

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
  /** For `cancel_job`: the approved action being cancelled. */
  targetActionId?: string;
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  withdrawnReason?: string;
}

export type ActionStatus = "in_progress" | "done" | "failed" | "cancelled";

export type RaisedJobStatus = "open" | "cancelled";

/** An internal maintenance or housekeeping job logged via `raise_job`. */
export interface RaisedJob {
  id: string;
  department: "maintenance" | "housekeeping";
  summary: string;
  priority: "urgent" | "high" | "medium" | "low";
  details?: string;
  unitId: string | null;
  reservationId: string | null;
  status: RaisedJobStatus;
  createdAt: string;
  cancelledAt?: string;
  cancelReason?: string;
}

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
}

export interface StoredAction {
  id: string;
  conversationId: string;
  action: string;
  executor: ActionExecutor;
  channel?: "phone" | "email";
  /** The number to ring, or the address written to. */
  contact?: string;
  label: string;
  outcomeLabel?: string;
  detail?: string;
  /**
   * How this is described to the guest. Separate from `label`, which became
   * an instruction to the operator once human tasks existed — reusing one as
   * the other is how a guest gets told "Call the heating engineer for you".
   */
  guestLine?: string;
  update?: string;
  /** For `cancel_job`: the approved action this cancellation replaces. */
  targetActionId?: string;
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

export interface AgentState {
  /** Short case title for the sidebar, set once the issue is clear. */
  title?: string;
  approvals: StoredApproval[];
  actions: StoredAction[];
  /** Internal maintenance/housekeeping jobs logged via `raise_job`. */
  jobs?: RaisedJob[];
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
  /** Playbooks the agent loaded, and when. */
  playbookUses?: { id: string; at: string }[];
  /**
   * Every time the agent handed over. `handover` is the card on screen and is
   * cleared when the conversation goes back to the agent, which closing a case
   * does too; this is the record that it happened.
   */
  handovers?: Pick<Handover, "reason" | "urgency" | "at">[];
  /**
   * How far the playbook learner has read. A guest keeps one conversation for
   * life and it can hold many cases, so this is a watermark and not a flag:
   * the next close reviews only what came after it.
   */
  learnedAt?: string;
  learnedThroughMessageId?: string;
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
 * Fill the map from Postgres, once per process.
 *
 * Memoised on the promise rather than a boolean, so a burst of requests
 * during a cold start all wait on the same query instead of racing to run
 * it. Entry points await this before touching state; everything below it
 * stays synchronous, which is what keeps the tools simple.
 */
let hydration: Promise<void> | undefined;

export function ensureStateLoaded(): Promise<void> {
  hydration ??= loadAllCaseState()
    .then((loaded) => {
      const { byConversation } = store();
      for (const [id, state] of loaded) {
        // Anything written since the process started wins: it is newer than
        // the row, and overwriting it here would undo a live decision.
        if (!byConversation.has(id)) byConversation.set(id, heal(state));
      }
    })
    .catch((cause) => {
      // Already logged in the store. Swallowed here so a database that is
      // down degrades to memory rather than failing every request.
      console.error("[agent-state] hydration failed", cause);
    });
  return hydration;
}

/**
 * Mark a case as changed, and write it back shortly.
 *
 * Coalesced on a timer because one operator click can touch the state three
 * or four times — decide the approval, start the action, re-derive the
 * attention flag — and that is one row, not four round trips.
 */
const dirty = new Set<string>();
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
    ids.map((id) => {
      const state = store().byConversation.get(id);
      return state ? saveCaseState(id, state) : undefined;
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
    jobs: [],
    mode: "auto",
    needsAttention: false,
    events: [],
    progress: {},
    steps: [],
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
  state.jobs ??= [];
  state.events ??= [];
  state.progress ??= {};
  state.steps ??= [];
  state.needsAttention ??= false;
  state.mode ??= "auto";
  settleInterruptedSteps(state);
  return state;
}

/**
 * Recompute whether a person still owes this case anything.
 *
 * A pending approval, a job on somebody's desk, an unacknowledged handover, or
 * an unanswered close suggestion. Derived rather than tracked, because every
 * path that can clear the flag has to agree on what clearing it means — and
 * the one path that disagreed is how a conversation handed back to the agent
 * sat in "Need Attention" with nothing to attend to.
 */
function recomputeAttention(state: AgentState): void {
  const openApproval = state.approvals.some((a) => a.status === "pending");
  const openTask = state.actions.some(
    (a) => a.executor === "human" && a.status === "in_progress",
  );
  const openHandover = Boolean(
    state.handover && !state.handover.acknowledgedAt,
  );
  const openCloseSuggestion = Boolean(state.closeSuggestion);
  state.needsAttention =
    openApproval || openTask || openHandover || openCloseSuggestion;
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
  targetActionId?: string;
}): StoredApproval {
  const state = stateFor(input.conversationId);

  // One pending approval per action (and target action, when cancelling) at a
  // time. A guest who writes three times about the same leak should not
  // produce three identical plumber cards.
  const duplicate = state.approvals.find(
    (approval) =>
      approval.status === "pending" &&
      approval.action === input.action &&
      (input.targetActionId
        ? approval.targetActionId === input.targetActionId
        : true),
  );
  if (duplicate) return duplicate;

  const approval: StoredApproval = {
    ...input,
    id: randomUUID(),
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  state.approvals.push(approval);
  state.needsAttention = true;
  state.attentionReason = input.title;
  touch(input.conversationId);
  return approval;
}

/**
 * Withdraw a pending approval before a human acts on it.
 *
 * Used when the guest says the problem resolved itself before anyone approved
 * dispatching a vendor. Nothing was sent externally, so withdrawing is safe
 * and immediately clears the pending gate.
 */
export function withdrawApproval(
  conversationId: string,
  approvalId: string,
  reason: string,
): StoredApproval | undefined {
  const state = stateFor(conversationId);
  const approval = state.approvals.find((candidate) => candidate.id === approvalId);
  if (!approval || approval.status !== "pending") return undefined;

  approval.status = "withdrawn";
  approval.decidedAt = new Date().toISOString();
  approval.withdrawnReason = reason;
  recomputeAttention(state);
  touch(conversationId);
  return approval;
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
  // A call is work for a person; everything else the agent carries out.
  const executor: ActionExecutor =
    approval.channel === "phone" ? "human" : "agent";
  const labels = labelFor(approval.action, subject, executor);
  const action: StoredAction = {
    id: randomUUID(),
    conversationId: approval.conversationId,
    action: approval.action,
    executor,
    channel: approval.channel,
    contact: approval.party?.contact,
    label: labels.running,
    outcomeLabel: labels.done,
    guestLine: labels.guest,
    detail: approval.party
      ? [approval.party.name, approval.party.detail].filter(Boolean).join(" · ")
      : undefined,
    targetActionId: approval.targetActionId,
    status: "in_progress",
    startedAt: new Date().toISOString(),
  };
  state.actions.push(action);

  // When a cancellation is approved for an action that is still in flight,
  // settle the original action as cancelled so only the cancellation task
  // remains open on the case.
  if (approval.action === "cancel_job" && approval.targetActionId) {
    const target = state.actions.find(
      (candidate) => candidate.id === approval.targetActionId,
    );
    if (target && target.status !== "cancelled") {
      target.status = "cancelled";
      target.update = approval.rationale
        ? `Cancelled: ${approval.rationale}`
        : "Cancelled";
      target.completedAt ??= new Date().toISOString();
    }
  }

  // Approving a call does not take it off the operator's plate — it puts it
  // on. The conversation stays flagged until somebody has actually rung.
  if (executor === "human") {
    state.needsAttention = true;
    state.attentionReason = labels.running;
  } else {
    recomputeAttention(state);
  }

  touch(approval.conversationId);
  return { approval, action };
}

/** What the guest is told. Describes, never instructs, and promises nothing. */
function guestLineFor(action: string, subject: string): string {
  switch (action) {
    case "dispatch_vendor":
      return `We are arranging a ${subject} for you`;
    case "cancel_job":
      return `We are cancelling the ${subject} for you`;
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
      case "cancel_job":
        return {
          running: `Call to cancel the ${subject}`,
          done: `Cancelled the ${subject}`,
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
    case "cancel_job":
      return {
        running: `Emailed to cancel ${subject}`,
        done: `Cancelled ${subject}`,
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
 * Record an internal maintenance or housekeeping job opened by `raise_job`.
 *
 * Stored in `AgentState` so the agent and operators can see it on later turns
 * and cancel it if the problem resolves itself.
 */
export function recordRaisedJob(
  conversationId: string,
  input: {
    department: "maintenance" | "housekeeping";
    summary: string;
    priority: "urgent" | "high" | "medium" | "low";
    details?: string;
    unitId: string | null;
    reservationId: string | null;
  },
): RaisedJob {
  const state = stateFor(conversationId);
  const job: RaisedJob = {
    id: randomUUID(),
    department: input.department,
    summary: input.summary,
    priority: input.priority,
    details: input.details || undefined,
    unitId: input.unitId,
    reservationId: input.reservationId,
    status: "open",
    createdAt: new Date().toISOString(),
  };
  (state.jobs ??= []).push(job);
  touch(conversationId);
  return job;
}

/** Cancel an internal job opened by `raise_job`. */
export function cancelRaisedJob(
  conversationId: string,
  jobId: string,
  reason: string,
): RaisedJob | undefined {
  const state = stateFor(conversationId);
  const job = (state.jobs ?? []).find((candidate) => candidate.id === jobId);
  if (!job || job.status !== "open") return undefined;
  job.status = "cancelled";
  job.cancelledAt = new Date().toISOString();
  job.cancelReason = reason;
  touch(conversationId);
  return job;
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
  (state.handovers ??= []).push({
    reason: handover.reason,
    urgency: handover.urgency,
    at: handover.at,
  });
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
  state.closedAt = new Date().toISOString();
  state.progress.closed ??= state.closedAt;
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
  state.closedAt = undefined;
  delete state.progress.closed;
  recomputeAttention(state);
  touch(conversationId);
}

/** The operator says "not yet". The case stays open and stays theirs. */
export function dismissCloseSuggestion(conversationId: string): void {
  const state = stateFor(conversationId);
  state.closeSuggestion = undefined;
  recomputeAttention(state);
  touch(conversationId);
}

export function recordPlaybookUsed(
  conversationId: string,
  playbookId: string,
): void {
  const state = stateFor(conversationId);
  (state.playbookUses ??= []).push({
    id: playbookId,
    at: new Date().toISOString(),
  });
  touch(conversationId);
}

/** Move the learner's watermark. See `AgentState.learnedAt`. */
export function markCaseLearned(
  conversationId: string,
  through: { at: string; messageId?: string },
): void {
  const state = stateFor(conversationId);
  state.learnedAt = through.at;
  if (through.messageId) state.learnedThroughMessageId = through.messageId;
  touch(conversationId);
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

export async function deleteAgentState(conversationId: string): Promise<void> {
  dirty.delete(conversationId);
  store().byConversation.delete(conversationId);
  await deleteCaseState(conversationId);
}

export function clearAgentState(): void {
  dirty.clear();
  store().byConversation.clear();
}
