import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import { runAgentTurn } from "@/lib/agent/run";
import {
  advancePhase,
  closeCase,
  completeAction,
  createApproval,
  decideApproval,
  finishToolStep,
  getAgentState,
  PHASE_TITLE_MAX,
  recordHandover,
  reopenCase,
  startToolStep,
  type AgentState,
  type StoredPhase,
  type StoredToolStep,
} from "@/lib/agent/state";
import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { PROGRESS_TOOL } from "@/lib/agent/tools/types";
import { toCasePhases } from "@/lib/conversations/to-dashboard";
import type { Conversation } from "@/lib/conversations/types";

const openOnes = (id: string) =>
  getAgentState(id).phases.filter((phase) => phase.status === "open");

describe("case stages", () => {
  it("opens the first stage, ignores a repeat, and checks it off on the next", () => {
    const id = randomUUID();

    const first = advancePhase(id, "Investigating the leak");
    assert.ok(first.ok && first.changed && !first.previous);

    const repeat = advancePhase(id, "  investigating   THE leak ");
    assert.ok(repeat.ok && !repeat.changed, "same stage, different spacing and case");

    const next = advancePhase(id, "Arranging a plumber");
    assert.ok(next.ok && next.changed);
    assert.equal(next.previous?.title, "Investigating the leak");

    const [done, open] = getAgentState(id).phases;
    assert.equal(done.status, "done");
    assert.ok(done.completedAt);
    assert.equal(open.title, "Arranging a plumber");
    assert.equal(openOnes(id).length, 1, "never more than one open stage");
  });

  it("treats a re-wording that only adds or drops articles or punctuation as the same stage", () => {
    const id = randomUUID();
    const first = advancePhase(id, "Investigating heating issue");
    assert.ok(first.ok && first.changed);

    // The first is the pair from a live run: the agent named the stage it
    // was already at a second time, with "the".
    for (const again of [
      "Investigating the heating issue",
      "Investigating a heating issue.",
      "Investigating heating-issue",
      "investigating: the heating issue!",
    ]) {
      const result = advancePhase(id, again);
      assert.ok(result.ok && !result.changed, `"${again}" is the stage already open`);
    }

    const phases = getAgentState(id).phases;
    assert.equal(phases.length, 1, "no second row for the same step");
    assert.equal(phases[0].title, "Investigating heating issue", "the first wording is kept");
  });

  it("keeps stages apart that differ by a real word", () => {
    for (const [first, second] of [
      ["Waiting for the engineer", "Waiting for the guest"],
      ["Investigating the leak", "Investigating the boiler"],
      ["Arranging a plumber", "Arranging a locksmith"],
    ]) {
      const id = randomUUID();
      advancePhase(id, first);
      const next = advancePhase(id, second);
      assert.ok(next.ok && next.changed, `"${second}" is not "${first}"`);
      assert.equal(next.previous?.title, first);
    }

    // A name with no words left once articles and punctuation go has nothing
    // to match on, so it is only ever the same as itself.
    const id = randomUUID();
    advancePhase(id, "The");
    const other = advancePhase(id, "A");
    assert.ok(other.ok && other.changed);
  });

  it("will not let the agent name the end of the case", () => {
    const id = randomUUID();
    for (const title of ["Closed", "Closing the ticket", "Case resolved"]) {
      const refused = advancePhase(id, title);
      assert.equal(refused.ok, false, `"${title}" must go through close_case`);
    }
    assert.equal(getAgentState(id).phases.length, 0);

    // The guard is on closing words, not on anything that sounds final.
    assert.ok(advancePhase(id, "Confirming the fix with the guest").ok);
  });

  it("cleans and caps a title written after reading the guest", () => {
    const id = randomUUID();
    const flattened = advancePhase(id, "Arranging\na plumber\t\u0007now");
    assert.ok(flattened.ok);
    assert.equal(flattened.current.title, "Arranging a plumber now");

    const long = advancePhase(id, "Waiting ".repeat(40));
    assert.ok(long.ok);
    assert.ok(long.current.title.length <= PHASE_TITLE_MAX);
    assert.ok(long.current.title.endsWith("…"));

    assert.equal(advancePhase(id, " \n ").ok, false);
  });

  it("adds Closed only once a close gets past the open-work check", () => {
    const id = randomUUID();
    advancePhase(id, "Arranging a plumber");
    const approval = createApproval({
      conversationId: id,
      action: "dispatch_vendor",
      subject: "Plumber",
      title: "Someone needs to call a plumber",
      rationale: "Leak under the sink",
      channel: "phone",
      facts: [],
    });

    assert.equal(closeCase(id).closed, false);
    assert.equal(getAgentState(id).phases.length, 1, "a refused close adds nothing");

    const decided = decideApproval(approval.id, "approved");
    assert.ok(decided?.action);
    completeAction(decided.action.id, "Plumber fixed it", "done");

    assert.equal(closeCase(id).closed, true);
    const phases = getAgentState(id).phases;
    assert.deepEqual(
      phases.map((phase) => [phase.title, phase.status, phase.kind]),
      [
        ["Arranging a plumber", "done", undefined],
        ["Closed", "done", "closed"],
      ],
    );
  });

  it("treats an operator's reopen as the same issue, picked up again", () => {
    const id = randomUUID();
    advancePhase(id, "Investigating the leak");
    closeCase(id);
    reopenCase(id);

    const shown = () => toCasePhases(getAgentState(id)).map((phase) => phase.title);
    assert.deepEqual(shown(), ["Investigating the leak", "Closed", "Reopened"]);
    assert.equal(openOnes(id)[0]?.kind, "reopened");

    advancePhase(id, "Investigating the drip again");
    assert.equal(openOnes(id)[0]?.title, "Investigating the drip again");
    assert.equal(getAgentState(id).phases.at(-2)?.status, "done");
    assert.equal(shown().length, 4, "same issue: nothing is cleared");
  });

  it("starts a clean list when a closed case picks up a new issue", () => {
    const id = randomUUID();
    advancePhase(id, "Investigating the leak");
    startToolStep(id, { tool: "raise_job", runningTitle: "r", doneTitle: "d" });
    closeCase(id);

    // The guest writes again; this turn looks something up first, then names
    // the stage.
    const lookup = startToolStep(id, {
      tool: "find_booking",
      runningTitle: "r",
      doneTitle: "d",
    });
    finishToolStep(id, lookup.id, {});
    const fresh = advancePhase(id, "Fixing the Wi-Fi");

    assert.ok(fresh.ok && fresh.changed);
    assert.equal(getAgentState(id).closedAt, undefined, "a case being worked is not closed");

    const shown = toCasePhases(getAgentState(id));
    assert.deepEqual(
      shown.map((phase) => [phase.title, phase.steps.map((step) => step.tool)]),
      [["Fixing the Wi-Fi", ["find_booking"]]],
      "only the new issue, with this turn's lookup in it",
    );

    // Hidden is not deleted: the transcript is complete.
    assert.deepEqual(
      getAgentState(id).phases.map((phase) => [phase.title, phase.issue]),
      [
        ["Investigating the leak", 1],
        ["Closed", 1],
        ["Fixing the Wi-Fi", 2],
      ],
    );
  });

  it("starts a new issue when an escalation reopened the closed case first", () => {
    const id = randomUUID();
    advancePhase(id, "Investigating cold shower water");
    closeCase(id);

    // A break-in is reported. The agent escalates before it names the stage,
    // and the escalation clears the close on its own.
    startToolStep(id, {
      tool: "escalate_to_human",
      runningTitle: "r",
      doneTitle: "d",
    });
    recordHandover({
      conversationId: id,
      reason: "Guest reports a break-in",
      urgency: "urgent",
    });
    assert.equal(getAgentState(id).closedAt, undefined);

    advancePhase(id, "Emergency: break-in reported");

    assert.deepEqual(
      toCasePhases(getAgentState(id)).map((phase) => [
        phase.title,
        phase.steps.map((step) => step.tool),
      ]),
      [["Emergency: break-in reported", ["escalate_to_human"]]],
      "the old issue's stages are gone, and the escalation belongs to the new one",
    );
    assert.equal(
      getAgentState(id).needsAttention,
      true,
      "naming the stage must not take the emergency out of Need Attention",
    );
  });

  it("ends every issue on Closed, even one the agent never named a stage on", () => {
    const id = randomUUID();
    startToolStep(id, { tool: "find_booking", runningTitle: "r", doneTitle: "d" });
    assert.equal(closeCase(id).closed, true);

    const [closed] = toCasePhases(getAgentState(id));
    assert.equal(closed.title, "Closed");
    assert.deepEqual(closed.steps.map((step) => step.tool), ["find_booking"]);
  });

  it("starts the next issue cleanly on a case closed before stages existed", () => {
    const id = randomUUID();
    startToolStep(id, { tool: "raise_job", runningTitle: "r", doneTitle: "d" });
    closeCase(id);
    // As a case closed by an older build would load: closed, no stages.
    getAgentState(id).phases.length = 0;

    advancePhase(id, "Fixing the Wi-Fi");
    const [only] = toCasePhases(getAgentState(id));
    assert.equal(only.title, "Fixing the Wi-Fi");
    assert.deepEqual(only.steps, [], "the old issue's calls stay out");
  });
});

describe("the update_progress tool", () => {
  const tool = TOOLS_BY_NAME.get(PROGRESS_TOOL)!;
  const context = (conversationId: string) => ({
    conversationId,
    waId: "2340007893990",
  });

  it("runs without approval: it changes nothing outside the panel", () => {
    assert.equal(tool.gate, "auto");
  });

  it("hands a refusal back to the model as an error", async () => {
    const outcome = await tool.execute({ stage: "Resolved" }, context(randomUUID()));
    assert.equal(outcome.kind, "result");
    assert.ok(
      outcome.kind === "result" &&
        typeof (outcome.output as { error?: unknown }).error === "string",
    );
  });
});

describe("stages on the dashboard", () => {
  const step = (tool: string, status: StoredToolStep["status"] = "done"): StoredToolStep => ({
    id: randomUUID(),
    tool,
    runningTitle: tool,
    doneTitle: tool,
    status,
    // Deliberately identical: grouping must not depend on the clock.
    startedAt: "2026-11-29T07:00:00.000Z",
  });
  const phase = (
    title: string,
    fromStep: number,
    status: StoredPhase["status"],
    issue = 1,
  ): StoredPhase => ({
    id: randomUUID(),
    title,
    status,
    startedAt: "2026-11-29T07:00:00.000Z",
    fromStep,
    issue,
  });

  it("files each call under the stage it was made in, by position", () => {
    const agent = {
      steps: [
        step("find_booking"), // 0: before the agent named a stage
        step(PROGRESS_TOOL), // 1: names stage 1, hidden
        step("get_apartment", "error"), // 2
        step(PROGRESS_TOOL, "error"), // 3: a failed update stays visible
        step(PROGRESS_TOOL), // 4: names stage 2, hidden
        step("raise_job"), // 5
      ],
      phases: [
        // A case's first stage starts at 0, owning the lookups before it.
        phase("Investigating the leak", 0, "done"),
        phase("Arranging a plumber", 5, "open"),
      ],
    } as unknown as AgentState;

    const grouped = toCasePhases(agent).map((p) => [
      p.title,
      p.steps.map((s) => s.tool),
    ]);
    assert.deepEqual(grouped, [
      ["Investigating the leak", ["find_booking", "get_apartment", PROGRESS_TOOL]],
      ["Arranging a plumber", ["raise_job"]],
    ]);
  });

  it("has no stages for a case that never named one", () => {
    assert.deepEqual(toCasePhases({ steps: [step("find_booking")], phases: [] } as unknown as AgentState), []);
  });
});

/** Drives the real loop; only the network call to Gemini is replaced. */
describe("a turn that names a stage", () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.GEMINI_API_KEY;
  let replies: unknown[] = [];
  let calls = 0;

  before(() => {
    process.env.GEMINI_API_KEY = "test";
    globalThis.fetch = async () => {
      calls += 1;
      const parts = replies.shift() ?? [{ text: "ok" }];
      return Response.json({
        candidates: [{ content: { role: "model", parts } }],
      });
    };
  });
  beforeEach(() => {
    calls = 0;
  });
  after(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = realKey;
  });

  const conversation = (): Conversation => {
    const id = randomUUID();
    const now = new Date().toISOString();
    return {
      id,
      waId: "2340007893990",
      messages: [
        {
          id: randomUUID(),
          conversationId: id,
          direction: "inbound",
          author: "tenant",
          kind: "text",
          text: "My sink is leaking",
          status: "delivered",
          createdAt: now,
        },
      ],
      createdAt: now,
    } as unknown as Conversation;
  };

  it("costs no extra model call when the stage comes with the reply", async () => {
    const guest = conversation();
    replies = [
      [
        { functionCall: { name: PROGRESS_TOOL, args: { stage: "Investigating the leak" } } },
        { text: "Sorry about that. Is it dripping from the tap or under the sink?" },
      ],
    ];

    const turn = await runAgentTurn(guest);

    assert.equal(calls, 1, "one model call for the whole turn");
    assert.equal(turn.kind, "reply");
    assert.match(turn.kind === "reply" ? turn.text : "", /tap or under the sink/);
    assert.equal(openOnes(guest.id)[0]?.title, "Investigating the leak");
  });

  it("still asks again when the stage came on its own, with nothing to say", async () => {
    const guest = conversation();
    replies = [
      [{ functionCall: { name: PROGRESS_TOOL, args: { stage: "Investigating the leak" } } }],
      [{ text: "Is it dripping from the tap or under the sink?" }],
    ];

    const turn = await runAgentTurn(guest);

    assert.equal(calls, 2);
    assert.equal(turn.kind, "reply");
  });

  it("does not take a lookup's reply as the answer", async () => {
    const guest = conversation();
    replies = [
      [
        { functionCall: { name: "find_booking", args: {} } },
        { functionCall: { name: PROGRESS_TOOL, args: { stage: "Investigating the leak" } } },
        { text: "Let me check your booking." },
      ],
      [{ text: "You are in Lindenhof Studio 11. Is it the kitchen sink?" }],
    ];

    const turn = await runAgentTurn(guest);

    assert.equal(calls, 2, "a lookup's result must reach the model");
    assert.match(turn.kind === "reply" ? turn.text : "", /Lindenhof/);
  });
});
