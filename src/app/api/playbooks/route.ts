/**
 * Playbooks for the operator: what the agent can load, and what the learner
 * suggests. Behind the dashboard login in `src/proxy.ts`.
 *
 *   GET     ?view=drafts for the suggestions alone, which the dashboard polls
 *   POST    { draftId, decision: "approved" | "rejected" }
 *   DELETE  ?id=<learned id> or <built-in>.addendum; built-ins are refused
 */

import type { NextRequest } from "next/server";
import { connection } from "next/server";

import {
  decideDraft,
  deleteLearnedPlaybook,
  ensurePlaybooksLoaded,
  isBuiltInPlaybook,
  listDrafts,
  listPlaybookDetails,
  loadPlaybook,
} from "@/lib/agent/playbooks";
import { ensureStateLoaded, recordEvent } from "@/lib/agent/state";
import type { PlaybookSuggestion } from "@/lib/domain/types";

function suggestions(): PlaybookSuggestion[] {
  return listDrafts().map((draft) => ({
    id: draft.id,
    targetId: draft.targetId,
    label: draft.label,
    when: draft.when,
    content: draft.content,
    currentContent: draft.baseContent,
    kind: draft.baseContent
      ? "update"
      : isBuiltInPlaybook(draft.targetId)
        ? "addition"
        : "new",
    rationale: draft.rationale,
    evidence: draft.evidence,
    warnings: draft.warnings,
  }));
}

export async function GET(request: NextRequest): Promise<Response> {
  // Read from memory, which Next cannot see. See api/conversations.
  await connection();
  await ensurePlaybooksLoaded();
  const drafts = suggestions();
  return Response.json(
    request.nextUrl.searchParams.get("view") === "drafts"
      ? { drafts }
      : { drafts, playbooks: listPlaybookDetails() },
  );
}

export async function POST(request: NextRequest): Promise<Response> {
  let body: { draftId?: unknown; decision?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }
  const draftId = typeof body.draftId === "string" ? body.draftId : "";
  const { decision } = body;
  if (!draftId) {
    return Response.json({ error: "draftId is required" }, { status: 400 });
  }
  if (decision !== "approved" && decision !== "rejected") {
    return Response.json(
      { error: 'decision must be "approved" or "rejected"' },
      { status: 400 },
    );
  }

  await Promise.all([ensurePlaybooksLoaded(), ensureStateLoaded()]);

  let result;
  try {
    result = await decideDraft(draftId, decision);
  } catch (cause) {
    console.error(`[playbooks] deciding ${draftId} failed`, cause);
    return Response.json(
      { error: "The decision could not be saved. Try again." },
      { status: 503 },
    );
  }
  if (!result.ok) {
    return Response.json(
      { error: result.error, code: result.code },
      { status: result.code === "not_found" ? 404 : 409 },
    );
  }

  const { draft } = result;
  for (const conversationId of draft.sourceConversationIds) {
    recordEvent(conversationId, {
      type: "playbook",
      source: "Operator",
      summary: `Playbook "${draft.label}" ${decision}`,
    });
  }
  return Response.json({
    decision,
    playbookId: draft.targetId,
    content: loadPlaybook(draft.targetId),
  });
}

export async function DELETE(request: NextRequest): Promise<Response> {
  const id = request.nextUrl.searchParams.get("id")?.trim() ?? "";
  if (!id) return Response.json({ error: "id is required" }, { status: 400 });
  if (isBuiltInPlaybook(id)) {
    return Response.json(
      {
        error: `"${id}" is built in. Pass "${id}.addendum" to remove its learned notes.`,
      },
      { status: 400 },
    );
  }

  await ensurePlaybooksLoaded();
  try {
    if (!(await deleteLearnedPlaybook(id))) {
      return Response.json(
        { error: `no learned playbook or addendum "${id}"` },
        { status: 404 },
      );
    }
  } catch (cause) {
    console.error(`[playbooks] deleting ${id} failed`, cause);
    return Response.json(
      { error: "It could not be removed. Try again." },
      { status: 503 },
    );
  }
  return Response.json({ deleted: true, id });
}
