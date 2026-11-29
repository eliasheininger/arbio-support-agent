/**
 * Dev only: run one of the agent's tools by hand.
 *
 * The agent decides which tool to call and with what. When an answer looks
 * wrong it is rarely obvious whether the model chose badly or the tool
 * returned badly, and re-running a whole conversation to find out is slow.
 * This separates the two: call the tool directly and look at what it gives
 * back.
 *
 * GET lists the tools and their gates. POST runs one.
 * Unreachable in a production build unless WHATSAPP_MODE is explicitly "mock".
 */

import type { NextRequest } from "next/server";
import { connection } from "next/server";

import { ensurePlaybooksLoaded } from "@/lib/agent/playbooks";
import { ensureStateLoaded } from "@/lib/agent/state";
import { TOOLS, TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import type { ToolContext } from "@/lib/agent/tools/types";
import { isSimulatorEnabled } from "@/lib/whatsapp";

export async function GET(): Promise<Response> {
  await connection();
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  // load_playbook lists the approved playbooks, so they have to be in memory.
  await ensurePlaybooksLoaded();
  return Response.json({
    tools: TOOLS.map((tool) => ({
      name: tool.name,
      gate: tool.gate,
      description: tool.description,
      parameters: tool.parameters,
    })),
  });
}

interface RunBody {
  name?: unknown;
  args?: unknown;
  /**
   * The case the tool acts on. Defaults to a throwaway id, which is right for
   * the read-only tools this route was built for — but a tool that writes
   * state (`close_case`, and anything that records progress) then writes it
   * somewhere nothing can see. Pass a real one to exercise those against a
   * conversation the dashboard is showing.
   */
  conversationId?: unknown;
  waId?: unknown;
  reservationId?: unknown;
  unitId?: unknown;
}

export async function POST(request: NextRequest): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  let body: RunBody;
  try {
    body = (await request.json()) as RunBody;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  await ensureStateLoaded();

  const name = typeof body.name === "string" ? body.name : "";
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) {
    return Response.json(
      {
        error: `unknown tool ${name || "(none)"}`,
        known: [...TOOLS_BY_NAME.keys()],
      },
      { status: 400 },
    );
  }

  const context: ToolContext = {
    conversationId:
      typeof body.conversationId === "string" && body.conversationId.trim()
        ? body.conversationId.trim()
        : "dev",
    waId: typeof body.waId === "string" ? body.waId : "",
    reservationId:
      typeof body.reservationId === "string" ? body.reservationId : undefined,
    unitId: typeof body.unitId === "string" ? body.unitId : undefined,
  };

  const args =
    body.args && typeof body.args === "object"
      ? (body.args as Record<string, unknown>)
      : {};

  try {
    const outcome = await tool.execute(args, context);
    return Response.json({ tool: name, gate: tool.gate, outcome });
  } catch (cause) {
    // A tool throwing is a bug worth seeing in full, not a 500 with no detail.
    return Response.json({ tool: name, error: String(cause) }, { status: 500 });
  }
}
