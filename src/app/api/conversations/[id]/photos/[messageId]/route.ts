/**
 * A photo from a conversation, for the dashboard and the simulator.
 *
 * The bucket is private, so the server reads it and passes the bytes on. Only
 * a path recorded on a message can be reached this way.
 */

import { getConversation } from "@/lib/conversations/store";
import { loadPhoto } from "@/lib/storage/chat-images";

/** Anything else is not an id of ours, and Postgres would reject it with an error. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; messageId: string }> },
): Promise<Response> {
  const { id, messageId } = await params;
  const conversation = UUID.test(id) ? await getConversation(id) : undefined;
  const message = conversation?.messages.find((candidate) => candidate.id === messageId);
  if (!message) return new Response("Not Found", { status: 404 });

  try {
    const photo = await loadPhoto(message);
    if (!photo) return new Response("Not Found", { status: 404 });
    return new Response(photo.body, {
      headers: {
        "content-type": photo.contentType,
        // The bytes come from a tenant: never let them be read as anything else.
        "x-content-type-options": "nosniff",
        // A saved photo never changes.
        "cache-control": "private, max-age=86400, immutable",
      },
    });
  } catch (cause) {
    console.error(`[storage] photo of ${messageId} not readable: ${String(cause)}`);
    return new Response("Bad Gateway", { status: 502 });
  }
}
