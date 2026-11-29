/**
 * One turn of the agent.
 *
 * The loop is deliberately short-lived. It asks the model, runs whatever auto
 * tools it calls, and asks again — until the model either writes a reply or
 * reaches for a gated tool. A gated tool ends the turn there and then: the
 * proposal goes to a human, and the decision starts a *new* turn later.
 *
 * That is why there is no waiting here, and no resumable state. Minutes may
 * pass before someone approves, the process may restart in between, and none
 * of that matters if a turn is a pure function of the stored conversation.
 * The store is the state machine; this is just one step of it.
 */

import { randomUUID } from "node:crypto";

import type { Content, Part } from "@google/genai";

import type { Conversation } from "@/lib/conversations/types";

import { record, summarise } from "./activity";
import { resolveConversationBooking } from "./booking";
import {
  caseRecordFor,
  findOpenRequest,
  finishToolStep,
  markProgress,
  startToolStep,
} from "./state";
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
  // The flat is settled by the number they write from (or a booking already
  // verified in this conversation), before the model has said a word. Tools
  // scope themselves to it, so it cannot wait for the model to think of
  // calling find_booking.
  const booking = resolveConversationBooking(conversation.id, conversation.waId);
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
    // Re-read every round: a request this turn has already made shows up.
    const response = await callModel(contents, {
      caseRecord: caseRecordFor(conversation.id),
    });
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

    for (const [index, call] of calls.entries()) {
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
        // Already asked, or already being done: tell the model rather than
        // stopping the turn on a second card. It can then answer the guest,
        // or go on to what they actually asked this time.
        const open = findOpenRequest(
          conversation.id,
          outcome.proposal.action,
          outcome.proposal.subject,
        );
        if (open) {
          const already =
            open.kind === "pending"
              ? `Already requested and still waiting for a person to decide (request ${open.approval.id}). Do not ask again.`
              : `Already approved and under way: ${open.action.label}. Do not ask again.`;
          toolCalls.push({ name, args, gate: "approval", output: { already } });
          note("tool", name, { gate: "approval", args, summary: already });
          responseParts.push({
            functionResponse: { name, response: { result: { already } } },
          });
          continue;
        }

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
          text:
            text ||
            (await guestLineForApproval(contents, responseParts, calls, index, {
              name,
              proposal: outcome.proposal,
              caseRecord: caseRecordFor(conversation.id),
            })),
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
  const forced = await callModel(contents, {
    withTools: false,
    caseRecord: caseRecordFor(conversation.id),
  });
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

/**
 * The message to the guest when the turn stops for an approval.
 *
 * The model usually calls the gated tool without writing anything, and the
 * turn ends there — so the guest used to get one canned line, whatever they
 * had asked, even when they were locked out in the cold. This asks once
 * more, with tools taken away and the request on record, for a real reply:
 * what happens next, an answer to anything else they asked, and no promise.
 * Undefined if that fails too; the caller falls back to the canned line.
 */
async function guestLineForApproval(
  contents: Content[],
  answered: Part[],
  calls: { name?: string }[],
  index: number,
  pending: { name: string; proposal: ApprovalProposal; caseRecord?: string },
): Promise<string | undefined> {
  const parts: Part[] = [
    ...answered,
    {
      functionResponse: {
        name: pending.name,
        response: {
          result: {
            status:
              "Sent to an Arbio colleague, who decides. Nothing is confirmed yet.",
            request: pending.proposal.title,
            urgent: Boolean(pending.proposal.urgent),
          },
        },
      },
    },
    // Calls after the gated one in the same batch did not run. Every call
    // needs an answer, or the request is malformed.
    ...calls.slice(index + 1).map((call) => ({
      functionResponse: {
        name: call.name ?? "",
        response: { result: "Not run: the turn paused for a decision." },
      },
    })),
    {
      text: "Now write your WhatsApp reply to the guest. Say plainly what you have asked the team for and that you will confirm once they decide — no time, cost or outcome promised. Answer anything else the guest asked in their last message. If they are stuck or unsafe right now, say what they can do meanwhile.",
    },
  ];
  try {
    const response = await callModel([...contents, { role: "user", parts }], {
      withTools: false,
      caseRecord: pending.caseRecord,
    });
    return response.text?.trim() || undefined;
  } catch (error) {
    console.error("[agent] could not write the approval reply:", error);
    return undefined;
  }
}
