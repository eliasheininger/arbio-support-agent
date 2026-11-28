/** Dev only: empty the conversation store, so a demo can start clean. */

import { reset } from "@/lib/conversations/store";
import { isSimulatorEnabled } from "@/lib/whatsapp";

export async function POST(): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  reset();
  return Response.json({ ok: true });
}
