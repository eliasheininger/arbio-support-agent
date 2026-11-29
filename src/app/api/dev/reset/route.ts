/** Dev only: empty the conversation store, so a demo can start clean. */

import { ResetRefusedError, reset } from "@/lib/conversations/store";
import { isSimulatorEnabled, resolveConfig } from "@/lib/whatsapp";

export async function POST(): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  const { mode } = resolveConfig();
  if (mode !== "mock") {
    return Response.json(
      { error: `reset is off in ${mode} mode: it would delete real tenants' messages` },
      { status: 409 },
    );
  }
  try {
    await reset();
  } catch (cause) {
    // Pointed at the shared Supabase project, a reset would delete everyone's
    // messages. Only the local stack may be wiped.
    if (cause instanceof ResetRefusedError) {
      return Response.json({ error: cause.message }, { status: 409 });
    }
    throw cause;
  }
  return Response.json({ ok: true });
}
