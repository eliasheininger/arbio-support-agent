/**
 * The sidebar's whose-move rule: which section a conversation sits in and
 * which dot it carries. Orange is a person's move, blue the agent's; a pulse
 * is happening now (or, for a person, cannot wait). The section and the dot
 * must never disagree.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  attentionStatus,
  conversationMark,
  humanWorkPending,
} from "@/lib/domain/actors";
import type {
  ActiveAction,
  ApprovalRequest,
  Conversation,
  Handover,
  Message,
} from "@/lib/domain/types";

function message(author: Message["author"]): Message {
  return {
    id: `m-${author}`,
    author,
    body: "…",
    sentAt: "2026-11-29T10:00:00",
  } as Message;
}

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: "c1",
    waId: "4915500000000",
    title: "Test",
    status: "ongoing",
    mode: "auto",
    details: { property: "—", tenantName: "Test", checkInOut: "—" },
    messages: [message("tenant"), message("agent")],
    activeActions: [],
    steps: [],
    phases: [],
    ...overrides,
  };
}

const guestLast = [message("agent"), message("tenant")];

function action(executor: ActiveAction["executor"]): ActiveAction {
  return {
    id: `a-${executor}`,
    action: "dispatch_vendor",
    executor,
    label: "Call the plumber",
    status: "in_progress",
  } as ActiveAction;
}

const pendingApproval = { id: "ap1", status: "pending" } as ApprovalRequest;

function handover(urgency: Handover["urgency"], acknowledged = false): Handover {
  return {
    reason: "Guest asked for a person",
    urgency,
    at: "2026-11-29T10:00:00Z",
    acknowledgedAt: acknowledged ? "2026-11-29T10:05:00Z" : undefined,
  };
}

/** The dot and the section, side by side, so each case checks both. */
function read(c: Conversation, replying = false) {
  const mark = conversationMark(c, replying);
  return {
    section: attentionStatus(c),
    dot: mark ? `${mark.actor}:${mark.state}` : null,
    label: mark?.label ?? null,
  };
}

describe("blue: the agent's move", () => {
  it("pulses while the agent is replying to the guest", () => {
    assert.deepEqual(read(conversation({ messages: guestLast }), true), {
      section: "ongoing",
      dot: "agent:running",
      label: "The agent is replying",
    });
  });

  it("stays still when the agent owes a reply it has not produced in time", () => {
    assert.deepEqual(read(conversation({ messages: guestLast }), false), {
      section: "ongoing",
      dot: "agent:waiting",
      label: "The agent owes a reply",
    });
  });

  it("pulses while the agent carries out approved work", () => {
    assert.deepEqual(read(conversation({ activeActions: [action("agent")] })), {
      section: "ongoing",
      dot: "agent:running",
      label: "The agent is working on this",
    });
  });

  it("shows nothing when the agent spoke last and nothing is running", () => {
    assert.deepEqual(read(conversation()), {
      section: "ongoing",
      dot: null,
      label: null,
    });
  });
});

describe("orange: a person's move, and always under Need Attention", () => {
  it("is still for a task on a person's desk", () => {
    assert.deepEqual(read(conversation({ activeActions: [action("human")] })), {
      section: "needs_attention",
      dot: "human:waiting",
      label: "Waiting on you",
    });
  });

  it("pulses for a pending approval", () => {
    assert.deepEqual(read(conversation({ approval: pendingApproval })), {
      section: "needs_attention",
      dot: "human:running",
      label: "Urgent, waiting on you",
    });
  });

  it("pulses for an urgent handover, and is still for a routine one", () => {
    assert.equal(
      read(conversation({ mode: "manual", handover: handover("urgent") })).dot,
      "human:running",
    );
    assert.equal(
      read(conversation({ mode: "manual", handover: handover("medium") })).dot,
      "human:waiting",
    );
  });

  it("lets go of a handover once somebody has it", () => {
    const c = conversation({ handover: handover("urgent", true) });
    assert.equal(humanWorkPending(c), false);
    assert.equal(read(c).section, "ongoing");
  });

  it("counts a guest waiting in manual mode, where the reply is a person's", () => {
    assert.deepEqual(read(conversation({ mode: "manual", messages: guestLast }), true), {
      section: "needs_attention",
      dot: "human:waiting",
      label: "Waiting on you",
    });
  });

  it("counts a close suggestion in auto mode too", () => {
    const c = conversation({
      closeSuggestion: { reason: "Fixed", at: "2026-11-29T10:00:00Z" },
    });
    assert.equal(read(c).section, "needs_attention");
    assert.equal(read(c).dot, "human:waiting");
  });

  it("follows the server's flag when nothing on screen explains it", () => {
    // The agent asked for a person (flagForAttention): no card, just the flag.
    // Before, this row sat under Need Attention with a blue dot.
    assert.deepEqual(read(conversation({ status: "needs_attention" })), {
      section: "needs_attention",
      dot: "human:waiting",
      label: "Waiting on you",
    });
  });

  it("wins over the agent replying at the same time", () => {
    const c = conversation({ messages: guestLast, approval: pendingApproval });
    assert.equal(read(c, true).dot, "human:running");
  });
});

describe("closed", () => {
  it("carries no dot and stays under Closed, whoever spoke last", () => {
    const c = conversation({ status: "closed", messages: guestLast });
    assert.deepEqual(read(c, true), { section: "closed", dot: null, label: null });
  });
});
