/**
 * The main points of a case that has no named stages.
 *
 * Stages arrived with `update_progress` (ADR 0011). Every case from before
 * that — and any where the agent never named one — has only its raw tool
 * calls, and a list of ten "Looked up booking"s does not tell an operator
 * where the case stands.
 *
 * So the calls are grouped by what they did. Each call that acted on the case
 * — raised a job, asked to dispatch a vendor, closed the ticket — becomes a
 * stage, titled with what it did, and the lookups that led up to it fold
 * underneath as its evidence. Nothing is invented: every title is a call
 * that happened, in its own words. The old fixed checklist is not coming
 * back; its boxes hung on flags nothing reliably set.
 */

import {
  CLOSE_REFUSED_TITLE,
  PROGRESS_TOOL,
  READING_TOOLS,
} from "@/lib/agent/tools/types";

import type { AgentStep, CasePhase } from "./types";

export function milestonesFromTraces(
  steps: AgentStep[],
  { closed }: { closed: boolean },
): CasePhase[] {
  const stages: CasePhase[] = [];
  let behind: AgentStep[] = [];

  for (const step of steps) {
    // Only ever present on cases that do have named stages, but it is the
    // agent talking about its progress, not progress.
    if (step.tool === PROGRESS_TOOL) continue;
    behind.push(step);

    // An action that failed, or a close that was refused, is not a point
    // reached. It stays with the calls around it — still there when the
    // stage is opened, just not claiming to be where the case got to.
    const acted =
      !READING_TOOLS.has(step.tool) &&
      step.status === "done" &&
      step.doneTitle !== CLOSE_REFUSED_TITLE;
    if (!acted) continue;

    stages.push({
      id: `derived-${step.id}`,
      title: step.doneTitle,
      status: "done",
      startedAt: behind[0].startedAt,
      completedAt: step.completedAt,
      steps: behind,
    });
    behind = [];
  }

  // Whatever came after the last thing the agent did. A call still running
  // names it; otherwise it is the agent looking into something, which is
  // still going on unless the case is over.
  if (behind.length > 0) {
    const running = behind.findLast((step) => step.status === "running");
    const open = Boolean(running) || !closed;
    stages.push({
      id: `derived-${behind[0].id}`,
      title: running
        ? running.runningTitle
        : open
          ? "Investigating"
          : "Investigated",
      status: open ? "open" : "done",
      startedAt: behind[0].startedAt,
      completedAt: open ? undefined : behind.at(-1)?.completedAt,
      steps: behind,
    });
  }

  return stages;
}
