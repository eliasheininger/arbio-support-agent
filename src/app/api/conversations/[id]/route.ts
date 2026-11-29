/**
 * Delete a conversation and its associated agent state, activity entries, and
 * stored photos.
 */

import { clearActivityForConversation } from "@/lib/agent/activity";
import { deleteAgentState, ensureStateLoaded } from "@/lib/agent/state";
import { deleteConversation, getConversation } from "@/lib/conversations/store";
import { deleteConversationPhotos } from "@/lib/storage/chat-images";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const trimmed = id.trim();
  if (!trimmed) {
    return Response.json(
      { error: "conversation id is required" },
      { status: 400 },
    );
  }

  await ensureStateLoaded();
  const conversation = await getConversation(trimmed);
  if (!conversation) {
    return Response.json({ error: "no such conversation" }, { status: 404 });
  }

  await deleteConversation(trimmed);
  await deleteAgentState(trimmed);
  clearActivityForConversation(trimmed);
  void deleteConversationPhotos(conversation);

  return Response.json({ ok: true, id: trimmed });
}
