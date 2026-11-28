/**
 * The local WhatsApp simulator.
 *
 * A stand-in for a tenant's phone. Typing here sends a signed Cloud API payload
 * to the real webhook, so the whole inbound path runs without a Meta account,
 * a phone number, or a tunnel.
 *
 * Not part of the operator dashboard — this is a development tool, and it is
 * unreachable in a production build.
 */

import { notFound } from "next/navigation";

import { isSimulatorEnabled, resolveConfig } from "@/lib/whatsapp";

import { Simulator } from "./simulator";

export const metadata = {
  title: "WhatsApp simulator · Arbio",
  description: "Drive the WhatsApp webhook locally, without a phone number.",
};

export default async function SimulatorPage() {
  // Evaluated when the page is prerendered, so a production build bakes in a
  // real 404 rather than streaming a shell and discovering the gate too late.
  //
  // This is a stricter gate than the one on /api/dev/*, which runs per request:
  // setting WHATSAPP_MODE=mock only at runtime leaves those routes reachable
  // while this page stays a 404. That asymmetry errs closed, which is the right
  // direction for developer tooling in a deployed environment.
  if (!isSimulatorEnabled()) notFound();

  // Read on the server so the browser never sees tokens — only the mode and the
  // cosmetic business number.
  const config = resolveConfig();

  return (
    <Simulator
      mode={config.mode}
      businessPhoneNumber={config.displayPhoneNumber}
      graphApiVersion={config.graphApiVersion}
    />
  );
}
