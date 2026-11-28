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

import type { Content, Part } from "@google/genai";

import type { Conversation } from "@/lib/conversations/types";

import { callModel, geminiModel, openingContents } from "./gemini";
import { TOOLS_BY_NAME } from "./tools/registry";
import type { ApprovalProposal, ToolContext } from "./tools/types";

/**
 * How many times the model may call tools before it has to answer.
 *
 * Enough for a realistic chain — find the booking, read the flat, check the
 * knowledge base, then reply — and low enough that a model which has started
 * looping costs a tenant seconds rather than minutes.
 */
const MAX_STEPS = 6;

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

/**
 * Keeps the model honest about which flat it is talking about.
 *
 * Once `find_booking` has resolved a stay, later tools default to that
 * apartment rather than relying on the model to thread an id through every
 * call — a cheap way to remove a whole class of confident wrong answers.
 */
function rememberBooking(context: ToolContext, output: unknown): void {
  if (!output || typeof output !== "object") return;
  const bookings = (output as { bookings?: unknown }).bookings;
  if (!Array.isArray(bookings) || bookings.length === 0) return;
  const first = bookings[0] as { reservationId?: string; unitId?: string };
  context.reservationId ??= first.reservationId;
  context.unitId ??= first.unitId;
}

export async function runAgentTurn(
  conversation: Conversation,
): Promise<AgentTurn> {
  const contents: Content[] = openingContents(conversation);
  const context: ToolContext = {
    conversationId: conversation.id,
    waId: conversation.waId,
  };
  const toolCalls: ToolCallRecord[] = [];
  const model = geminiModel();
  let escalated = false;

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
        responseParts.push({
          functionResponse: {
            name,
            response: { error: `No such tool: ${name}` },
          },
        });
        continue;
      }

      const outcome = await tool.execute(args, context);

      if (outcome.kind === "needs_approval") {
        toolCalls.push({ name, args, gate: "approval" });
        return {
          kind: "approval",
          proposal: outcome.proposal,
          text,
          model,
          toolCalls,
        };
      }

      toolCalls.push({ name, args, gate: "auto", output: outcome.output });
      if (name === "find_booking") rememberBooking(context, outcome.output);
      if (name === "escalate_to_human") escalated = true;

      responseParts.push({
        functionResponse: {
          name,
          // The SDK requires an object here, and tools may return arrays.
          response: { result: outcome.output },
        },
      });
    }

    contents.push({ role: "user", parts: responseParts });
  }

  // Out of steps. Rather than leaving the tenant with nothing, hand over.
  return {
    kind: "reply",
    text: "Thanks — I am passing this to a colleague who will come back to you shortly.",
    model,
    toolCalls,
    escalated: true,
  };
}
