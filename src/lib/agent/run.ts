/**
 * One turn of the agent.
 *
 * The loop is deliberately short-lived. It asks the model, runs whatever auto
 * tools it calls, and asks again — until the model either writes a reply or
 * reaches for a gated tool. A gated tool ends the turn there and then: the
 * proposal goes to a human. Their decision is carried out by the routes, not by
 * the model: the next turn runs when the guest next writes.
 *
 * That is why there is no waiting here, and no resumable state. Minutes may
 * pass before someone approves, the process may restart in between, and none
 * of that matters if a turn is a pure function of the stored conversation.
 * The store is the state machine; this is just one step of it.
 */

import { randomUUID } from "node:crypto";

import type { Content, Part } from "@google/genai";

import { findReservationsByPhone } from "@/lib/arbio/queries";
import type { Conversation } from "@/lib/conversations/types";

import { record, summarise } from "./activity";
import { finishToolStep, markProgress, startToolStep } from "./state";
import { callModel, geminiModel, openingContents } from "./gemini";
import { describeToolCall, TOOLS_BY_NAME } from "./tools/registry";
import {
  PROGRESS_TOOL,
  type ApprovalProposal,
  type ToolContext,
  type ToolOutcome,
} from "./tools/types";

/**
 * How many times the model may call tools before it has to answer.
 *
 * A thorough case genuinely uses most of these: find the booking, read the
 * flat, check what work is scheduled, read the building, search the knowledge
 * base, raise a job, then propose something. Six was not enough — turns were
 * running out mid-investigation. The calls are local and cheap; this bound is
 * here to stop a loop, not to ration research.
 */
const MAX_STEPS = 10;

/** What a turn did, for the transcript and for the operator. */
export interface ToolCallRecord {
  name: string;
  args: Record<string, unknown>;
  gate: "auto" | "approval";
  /** Absent for a gated call: it did not run. */
  output?: unknown;
}

export type AgentTurn =
  | {
      kind: "reply";
      text: string;
      model: string;
      toolCalls: ToolCallRecord[];
      /** The agent asked for a human. The caller should stop auto-replying. */
      escalated: boolean;
    }
  | {
      kind: "approval";
      proposal: ApprovalProposal;
      /** Anything the model said before asking. Often empty. */
      text?: string;
      model: string;
      toolCalls: ToolCallRecord[];
    };

export async function runAgentTurn(
  conversation: Conversation,
): Promise<AgentTurn> {
  const contents: Content[] = await openingContents(conversation);
  // The flat is settled by the number they write from, before the model has
  // said a word. Tools scope themselves to it, so it cannot wait for the model
  // to think of calling find_booking.
  const booking = findReservationsByPhone(conversation.waId)[0];
  const context: ToolContext = {
    conversationId: conversation.id,
    waId: conversation.waId,
    reservationId: booking?.reservationId,
    unitId: booking?.unitId,
  };
  const toolCalls: ToolCallRecord[] = [];
  const model = geminiModel();
  let escalated = false;

  // One id per turn, so the simulator can group the calls that belong together.
  const turnId = randomUUID();
  const note = (
    type: "tool" | "turn",
    name: string,
    extra: {
      gate?: "auto" | "approval";
      args?: Record<string, unknown>;
      summary?: string;
    } = {},
  ) =>
    record({
      type,
      turnId,
      conversationId: conversation.id,
      waId: conversation.waId,
      name,
      ...extra,
    });

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const response = await callModel(contents);
    const calls = response.functionCalls ?? [];
    const text = response.text?.trim();

    if (calls.length === 0) {
      if (!text) {
        const reason =
          response.candidates?.[0]?.finishReason ?? "no candidates";
        throw new Error(
          `Gemini returned neither text nor a tool call (${reason})`,
        );
      }
      return { kind: "reply", text, model, toolCalls, escalated };
    }

    // Keep the model's own turn in the history, or the tool results that
    // follow have nothing to attach to.
    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) contents.push(modelContent);

    const responseParts: Part[] = [];

    for (const call of calls) {
      const name = call.name ?? "";
      const args = (call.args ?? {}) as Record<string, unknown>;
      const tool = TOOLS_BY_NAME.get(name);

      if (!tool) {
        // Hallucinated tool. Say so rather than failing the turn: the model
        // usually recovers and answers with what it already has.
        note("tool", name, { summary: "unknown tool — told the model so" });
        const display = describeToolCall(name, args);
        const unknown = startToolStep(conversation.id, {
          tool: name,
          ...display,
        });
        finishToolStep(conversation.id, unknown.id, {
          description: "The agent asked for a tool that does not exist",
          status: "error",
        });
        responseParts.push({
          functionResponse: {
            name,
            response: { error: `No such tool: ${name}` },
          },
        });
        continue;
      }

      const initial = tool.describe(args);
      const stepRecord = startToolStep(conversation.id, {
        tool: name,
        runningTitle: initial.runningTitle,
        doneTitle: initial.doneTitle,
        description: initial.description,
      });

      let outcome: ToolOutcome;
      try {
        outcome = await tool.execute(args, context);
      } catch (error) {
        finishToolStep(conversation.id, stepRecord.id, {
          description:
            error instanceof Error ? error.message : "Tool execution failed",
          status: "error",
        });
        throw error;
      }

      const finished = tool.describe(args, outcome);
      const hasError =
        outcome.kind === "result" &&
        typeof outcome.output === "object" &&
        outcome.output !== null &&
        "error" in outcome.output;
      finishToolStep(conversation.id, stepRecord.id, {
        doneTitle: finished.doneTitle,
        description: finished.description,
        status: hasError ? "error" : "done",
      });

      if (outcome.kind === "needs_approval") {
        toolCalls.push({ name, args, gate: "approval" });
        note("tool", name, {
          gate: "approval",
          args,
          summary: "needs approval — turn stopped",
        });
        note("turn", "awaiting approval", { summary: outcome.proposal.title });
        return {
          kind: "approval",
          proposal: outcome.proposal,
          text,
          model,
          toolCalls,
        };
      }

      toolCalls.push({ name, args, gate: "auto", output: outcome.output });
      // Reading the booking, the flat or the job list is the investigation.
      // Naming the stage is not: it reads nothing.
      if (name !== PROGRESS_TOOL) markProgress(conversation.id, "investigated");
      note("tool", name, {
        gate: "auto",
        args,
        summary: summarise(outcome.output),
      });
      if (name === "escalate_to_human") escalated = true;

      responseParts.push({
        functionResponse: {
          name,
          // The SDK requires an object here, and tools may return arrays.
          response: { result: outcome.output },
        },
      });
    }

    // A stage update needs nothing back from the model. When it came with the
    // reply, the reply is the answer, and asking the model again would spend
    // a whole round trip to hear "ok". This is what keeps progress inside the
    // agent's own call rather than costing one of its own.
    if (text && calls.every((call) => call.name === PROGRESS_TOOL)) {
      note("turn", "replied with a stage update", { summary: text });
      return { kind: "reply", text, model, toolCalls, escalated };
    }

    contents.push({ role: "user", parts: responseParts });
  }

  // Out of steps, but the turn has gathered plenty. Ask once more with the
  // tools taken away, so the model has to use what it has rather than keep
  // looking. Far better than a canned handover after real research.
  const forced = await callModel(contents, { withTools: false });
  const forcedText = forced.text?.trim();
  if (forcedText) {
    note("turn", "answered without tools", {
      summary: `after ${MAX_STEPS} rounds: ${forcedText}`,
    });
    return { kind: "reply", text: forcedText, model, toolCalls, escalated };
  }

  note("turn", "out of steps", {
    summary: `nothing usable after ${MAX_STEPS} rounds`,
  });
  return {
    kind: "reply",
    text: "Thanks — I am passing this to a colleague who will come back to you shortly.",
    model,
    toolCalls,
    escalated: true,
  };
}
