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
  party?: { name: string; detail?: string };
  facts: ApprovalFact[];
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
}

export type ActionStatus = "in_progress" | "done" | "failed";

export interface StoredAction {
  id: string;
  conversationId: string;
  action: string;
  label: string;
  outcomeLabel?: string;
  detail?: string;
  update?: string;
  status: ActionStatus;
  startedAt: string;
  completedAt?: string;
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

function stateFor(conversationId: string): AgentState {
  const { byConversation } = store();
  let state = byConversation.get(conversationId);
  if (!state) {
    state = { approvals: [], actions: [], needsAttention: false };
    byConversation.set(conversationId, state);
  }
  return state;
}

/** Read-only view. Returns an empty state rather than undefined. */
export function getAgentState(conversationId: string): AgentState {
  const existing = store().byConversation.get(conversationId);
  return existing ?? { approvals: [], actions: [], needsAttention: false };
}

export function createApproval(input: {
  conversationId: string;
  action: string;
  subject: string;
  title: string;
  rationale: string;
  party?: { name: string; detail?: string };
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
  const stillWaiting = state.approvals.some((a) => a.status === "pending");
  state.needsAttention = stillWaiting;
  state.attentionReason = stillWaiting ? state.attentionReason : undefined;

  if (decision === "declined") return { approval };

  const subject = approval.subject.toLowerCase();
  const action: StoredAction = {
    id: randomUUID(),
    conversationId: approval.conversationId,
    action: approval.action,
    label: labelFor(approval.action, subject).running,
    outcomeLabel: labelFor(approval.action, subject).done,
    detail: approval.party
      ? [approval.party.name, approval.party.detail].filter(Boolean).join(" · ")
      : undefined,
    status: "in_progress",
    startedAt: new Date().toISOString(),
  };
  state.actions.push(action);
  return { approval, action };
}

/** Plain wording per tool, rather than one phrase bent to fit all of them. */
function labelFor(
  action: string,
  subject: string,
): { running: string; done: string } {
  switch (action) {
    case "dispatch_vendor":
      return { running: `Contacting ${subject}`, done: `Contacted ${subject}` };
    case "offer_compensation":
      return { running: `Arranging ${subject}`, done: `${subject} arranged` };
    case "request_access_code":
      return { running: `Sending the ${subject}`, done: `Sent the ${subject}` };
    case "offer_move":
      return { running: "Arranging a move", done: "Move arranged" };
    case "change_booking":
      return { running: `Arranging a ${subject}`, done: `${subject} arranged` };
    case "contact_owner":
      return { running: "Contacting the owner", done: "Owner contacted" };
    default:
      return { running: `Working on ${subject}`, done: `${subject} done` };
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
    return action;
  }
  return undefined;
}

/** The agent handed over, or something needs a person for another reason. */
export function flagForAttention(conversationId: string, reason: string): void {
  const state = stateFor(conversationId);
  state.needsAttention = true;
  state.attentionReason = reason;
}

export function clearAgentState(): void {
  store().byConversation.clear();
}
