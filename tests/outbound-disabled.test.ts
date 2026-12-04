import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { getTransport, OUTBOUND_WHATSAPP_DISABLED, resetTransport } from "@/lib/whatsapp";

// The dashboard has no login, so nothing on it may reach a real phone. These
// pin that: even fully configured for Meta, every send goes to the mock.
const CLOUD_ENV = {
  WHATSAPP_MODE: "cloud",
  WHATSAPP_ACCESS_TOKEN: "test-token",
  WHATSAPP_PHONE_NUMBER_ID: "123456789",
  WHATSAPP_VERIFY_TOKEN: "test-verify",
  WHATSAPP_APP_SECRET: "test-secret",
};

describe("outbound WhatsApp while the dashboard is public", () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    resetTransport();
  });

  it("is switched off", () => {
    assert.equal(OUTBOUND_WHATSAPP_DISABLED, true);
  });

  it("sends through the mock even when Meta credentials are set", () => {
    for (const [name, value] of Object.entries(CLOUD_ENV)) {
      saved[name] = process.env[name];
      process.env[name] = value;
    }
    resetTransport();
    assert.equal(getTransport().transport.name, "mock");
  });
});
