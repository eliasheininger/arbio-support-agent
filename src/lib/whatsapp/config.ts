/**
 * WhatsApp configuration and mode resolution.
 *
 * The app talks to Meta's WhatsApp Cloud API. Two transports exist:
 *
 *   mock   no network. Outbound messages are recorded and shown in the local
 *          simulator. This is the default, so the app runs with no credentials
 *          and no phone number.
 *   cloud  real Graph API calls against a WhatsApp business phone number.
 *
 * The wire format is identical in both modes — only the transport differs.
 * See docs/whatsapp-integration.md.
 */

export type WhatsAppMode = "mock" | "cloud";

export interface WhatsAppConfig {
  mode: WhatsAppMode;
  /** Graph API version, e.g. "v27.0". */
  graphApiVersion: string;
  /** Meta's id for our business phone number; the send endpoint is keyed on it. */
  phoneNumberId: string;
  accessToken: string;
  /** Echoed back during the webhook GET handshake. Not a signing key. */
  verifyToken: string;
  /** App secret. Signs inbound payloads as X-Hub-Signature-256. */
  appSecret: string;
  /** Our number as tenants see it. Cosmetic; used by the simulator. */
  displayPhoneNumber: string;
}

/**
 * Stand-in values for mock mode so the app runs with an empty .env.local.
 *
 * These are deliberately obvious. `resolveConfig` refuses to start in cloud
 * mode without real values, so a placeholder can never reach Meta.
 */
const MOCK_DEFAULTS = {
  phoneNumberId: "000000000000000",
  accessToken: "mock-access-token",
  verifyToken: "mock-verify-token",
  appSecret: "mock-app-secret",
  displayPhoneNumber: "15550000000",
} as const;

/** Latest version used throughout Meta's current docs. Override per deployment. */
const DEFAULT_GRAPH_API_VERSION = "v27.0";

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function resolveMode(): WhatsAppMode {
  const explicit = env("WHATSAPP_MODE");
  if (explicit === "mock" || explicit === "cloud") return explicit;
  if (explicit !== undefined) {
    throw new Error(
      `WHATSAPP_MODE must be "mock" or "cloud", received "${explicit}".`,
    );
  }
  // Infer: credentials present means someone meant to talk to Meta.
  return env("WHATSAPP_ACCESS_TOKEN") && env("WHATSAPP_PHONE_NUMBER_ID")
    ? "cloud"
    : "mock";
}

export function resolveConfig(): WhatsAppConfig {
  const mode = resolveMode();

  if (mode === "cloud") {
    const missing = [
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_VERIFY_TOKEN",
      "WHATSAPP_APP_SECRET",
    ].filter((name) => !env(name));

    if (missing.length > 0) {
      throw new Error(
        `WhatsApp cloud mode requires ${missing.join(", ")}. ` +
          `Set them in .env.local, or unset WHATSAPP_MODE to run against the mock transport.`,
      );
    }
  }

  return {
    mode,
    graphApiVersion: env("WHATSAPP_GRAPH_API_VERSION") ?? DEFAULT_GRAPH_API_VERSION,
    phoneNumberId: env("WHATSAPP_PHONE_NUMBER_ID") ?? MOCK_DEFAULTS.phoneNumberId,
    accessToken: env("WHATSAPP_ACCESS_TOKEN") ?? MOCK_DEFAULTS.accessToken,
    verifyToken: env("WHATSAPP_VERIFY_TOKEN") ?? MOCK_DEFAULTS.verifyToken,
    appSecret: env("WHATSAPP_APP_SECRET") ?? MOCK_DEFAULTS.appSecret,
    displayPhoneNumber:
      env("WHATSAPP_DISPLAY_PHONE_NUMBER") ?? MOCK_DEFAULTS.displayPhoneNumber,
  };
}

/**
 * True when the local simulator and its dev-only routes should be reachable.
 *
 * In cloud mode too, outside production: replies in a simulated conversation
 * always take the mock transport (see simulated.ts), so the simulator can run
 * next to the live number without messaging anyone.
 */
export function isSimulatorEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || env("WHATSAPP_MODE") === "mock";
}
