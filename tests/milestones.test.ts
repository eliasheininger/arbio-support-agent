import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isGated, TOOLS } from "@/lib/agent/tools/registry";
import {
  CLOSE_REFUSED_TITLE,
  PROGRESS_TOOL,
  READING_TOOLS,
} from "@/lib/agent/tools/types";
import { milestonesFromTraces } from "@/lib/domain/milestones";
import type { AgentStep } from "@/lib/domain/types";

let n = 0;
function step(
  tool: string,
  title: string,
  status: AgentStep["status"] = "done",
): AgentStep {
  n += 1;
  return {
    id: `s${n}`,
    tool,
    runningTitle: `${title}…`,
    doneTitle: title,
    status,
    startedAt: `2025-11-29T10:${String(n).padStart(2, "0")}:00`,
    completedAt:
      status === "running"
        ? undefined
        : `2025-11-29T10:${String(n).padStart(2, "0")}:30`,
  };
}

describe("main points of a case without named stages", () => {
  it("makes each action a stage, with the lookups before it folded underneath", () => {
    const stages = milestonesFromTraces(
      [
        step("find_booking", "Looked up booking"),
        step("load_playbook", "Checked Arbio guidelines"),
        step("raise_job", "Logged maintenance job"),
        step("dispatch_vendor", "Requested vendor dispatch"),
      ],
      { closed: false },
    );
    assert.deepEqual(
      stages.map((s) => [s.title, s.status, s.steps.length]),
      [
        ["Logged maintenance job", "done", 3],
        ["Requested vendor dispatch", "done", 1],
      ],
    );
  });

  it("does not count a failed action as a point reached", () => {
    // The real shape of a case that tried to close with work still open.
    const stages = milestonesFromTraces(
      [
        step("close_case", "Could not close ticket", "error"),
        step("close_case", "Closed ticket"),
      ],
      { closed: true },
    );
    assert.equal(stages.length, 1);
    assert.equal(stages[0].title, "Closed ticket");
    assert.equal(stages[0].steps.length, 2);
    assert.ok(stages[0].steps.some((s) => s.status === "error"));
  });

  it("does not count a refused close as the case closing", () => {
    // How it is really stored: the call completed, the close did not happen.
    const stages = milestonesFromTraces(
      [
        step("raise_job", "Logged maintenance job"),
        step("close_case", CLOSE_REFUSED_TITLE),
        step("find_booking", "Looked up booking"),
        step("close_case", "Closed ticket"),
      ],
      { closed: true },
    );
    assert.deepEqual(
      stages.map((s) => [s.title, s.steps.length]),
      [
        ["Logged maintenance job", 1],
        ["Closed ticket", 3],
      ],
    );
  });

  it("calls trailing lookups on an open case an open investigation", () => {
    const [stage] = milestonesFromTraces(
      [step("find_booking", "Looked up booking")],
      { closed: false },
    );
    assert.equal(stage.title, "Investigating");
    assert.equal(stage.status, "open");
  });

  it("does not leave a closed case with an open stage", () => {
    const stages = milestonesFromTraces(
      [
        step("close_case", "Closed ticket"),
        step("find_booking", "Looked up booking"),
      ],
      { closed: true },
    );
    assert.ok(stages.every((s) => s.status === "done"));
    assert.equal(stages.at(-1)?.title, "Investigated");
  });

  it("names an open stage after the call still running", () => {
    const [stage] = milestonesFromTraces(
      [
        step("find_booking", "Looked up booking"),
        step("raise_job", "Logging maintenance job", "running"),
      ],
      { closed: false },
    );
    assert.equal(stage.title, "Logging maintenance job…");
    assert.equal(stage.status, "open");
  });

  it("leaves out the agent's own progress calls", () => {
    const stages = milestonesFromTraces(
      [step(PROGRESS_TOOL, "Updated progress"), step("raise_job", "Logged job")],
      { closed: false },
    );
    assert.equal(stages.length, 1);
    assert.equal(stages[0].steps.length, 1);
  });

  it("has nothing to say about a case with no calls", () => {
    assert.deepEqual(milestonesFromTraces([], { closed: false }), []);
  });
});

describe("READING_TOOLS against the registry", () => {
  const names = new Set(TOOLS.map((tool) => tool.name));

  it("names only tools that exist and run without approval", () => {
    for (const name of READING_TOOLS) {
      assert.ok(names.has(name), `${name} is not in the registry`);
      assert.equal(isGated(name), false, `${name} is gated, so it acts`);
    }
  });

  it("classifies every ungated tool, so a new one is a decision", () => {
    // The registry's "Acting — auto" section, and the progress tool. A new
    // auto tool fails here until someone says whether it is a read.
    const actingAuto = new Set([
      "verify_booking",
      "raise_job",
      "withdraw_request",
      "escalate_to_human",
      "close_case",
      PROGRESS_TOOL,
    ]);
    for (const tool of TOOLS) {
      if (isGated(tool.name)) continue;
      assert.ok(
        READING_TOOLS.has(tool.name) || actingAuto.has(tool.name),
        `${tool.name} is neither a read nor a known action — add it to READING_TOOLS or to this list`,
      );
    }
  });
});
