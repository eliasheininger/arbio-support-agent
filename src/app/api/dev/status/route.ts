/**
 * Dev only: pretend Meta reported a delivery status.
 *
 * The mock transport leaves outbound messages at `sent`, because inventing a
 * `delivered` would be a lie about something operators act on. This route
 * injects a real status webhook so that path can be exercised deliberately.
 */

import type { NextRequest } from "next/server";

import { isSimulatedMessageId, isSimulatorEnabled, resolveConfig } from "@/lib/whatsapp";
import { statusPayload } from "@/lib/whatsapp/fixtures";
import { deliverToWebhook } from "@/lib/whatsapp/simulator";
import type { WebhookStatus } from "@/lib/whatsapp/types";

const STATUSES: ReadonlySet<string> = new Set(["sent", "delivered", "read", "failed"]);

export async function POST(request: NextRequest): Promise<Response> {
  if (!isSimulatorEnabled()) {
    return Response.json({ error: "not found" }, { status: 404 });
  }

  const config = resolveConfig();

  let input: { providerMessageId?: unknown; status?: unknown; waId?: unknown };
  try {
    input = await request.json();
  } catch {
    return Response.json({ error: "expected a JSON body" }, { status: 400 });
  }

  const providerMessageId =
    typeof input.providerMessageId === "string" ? input.providerMessageId : "";
  const waId = typeof input.waId === "string" ? input.waId : "";
  const status = typeof input.status === "string" ? input.status : "";

  if (!providerMessageId || !waId) {
    return Response.json(
      { error: "providerMessageId and waId are required" },
      { status: 400 },
    );
  }
  if (!isSimulatedMessageId(providerMessageId)) {
    return Response.json(
      { error: "that message really went out; its status can only come from the provider" },
      { status: 409 },
    );
  }
  if (!STATUSES.has(status)) {
    return Response.json(
      { error: `status must be one of ${[...STATUSES].join(", ")}` },
      { status: 400 },
    );
  }

  const payload = statusPayload(config, {
    providerMessageId,
    waId,
    status: status as WebhookStatus["status"],
  });

  const outcome = await deliverToWebhook(payload, config, request.nextUrl.origin);
  return Response.json(outcome, { status: outcome.ok ? 200 : 502 });
}
