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

export type ApprovalStatus = "pending" | "approved" | "declined";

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
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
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

export interface AgentState {
  approvals: StoredApproval[];
  actions: StoredAction[];
  /**
   * Something here needs a person: an approval is waiting, or the agent
   * handed over. Drives the dot in the dashboard's conversation list.
   */
  needsAttention: boolean;
  attentionReason?: string;
  events: CaseEvent[];
  progress: CaseProgress;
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

function emptyState(): AgentState {
  return {
    approvals: [],
    actions: [],
    needsAttention: false,
    events: [],
    progress: {},
  };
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
  state.needsAttention ??= false;
  return state;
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
}): StoredApproval {
  const state = stateFor(input.conversationId);

  // One pending approval per action at a time. A guest who writes three times
  // about the same leak should not produce three identical plumber cards.
  const duplicate = state.approvals.find(
    (approval) =>
      approval.status === "pending" && approval.action === input.action,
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
  const openApproval = state.approvals.some((a) => a.status === "pending");
  const openTask = state.actions.some(
    (a) => a.executor === "human" && a.status === "in_progress",
  );
  state.needsAttention = openApproval || openTask;
  if (!state.needsAttention) state.attentionReason = undefined;

  if (decision === "declined") return { approval };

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

  return { approval, action };
}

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

    // The flag answers "does a person still have to do something here?", so
    // it has to account for both open approvals and open human tasks.
    const openApproval = state.approvals.some((a) => a.status === "pending");
    const openTask = state.actions.some(
      (a) => a.executor === "human" && a.status === "in_progress",
    );
    state.needsAttention = openApproval || openTask;
    if (!state.needsAttention) state.attentionReason = undefined;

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
    return action;
  }
  return undefined;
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

/** The agent handed over, or something needs a person for another reason. */
export function flagForAttention(conversationId: string, reason: string): void {
  const state = stateFor(conversationId);
  state.needsAttention = true;
  state.attentionReason = reason;
}

/** First write wins: a milestone records when it happened, not how often. */
export function markProgress(conversationId: string, key: ProgressKey): void {
  const state = stateFor(conversationId);
  state.progress[key] ??= new Date().toISOString();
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
  return entry;
}

/**
 * Close the case.
 *
 * Refused while a person still owes something, because a closed case with an
 * uncalled plumber on it is how a guest ends up forgotten.
 */
export function closeCase(
  conversationId: string,
): { closed: true } | { closed: false; reason: string } {
  const state = stateFor(conversationId);
  if (state.approvals.some((a) => a.status === "pending")) {
    return { closed: false, reason: "an approval is still waiting" };
  }
  if (state.actions.some((a) => a.status === "in_progress")) {
    return { closed: false, reason: "an action is still open" };
  }
  state.closedAt = new Date().toISOString();
  state.progress.closed ??= state.closedAt;
  state.needsAttention = false;
  state.attentionReason = undefined;
  return { closed: true };
}

export function clearAgentState(): void {
  store().byConversation.clear();
}
