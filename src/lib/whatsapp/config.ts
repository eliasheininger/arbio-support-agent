/**
 * WhatsApp configuration and mode resolution.
 *
 * Three transports exist, one of them in use at a time:
 *
 *   mock   no network. Outbound messages are recorded and shown in the local
 *          simulator. This is the default, so the app runs with no credentials
 *          and no phone number.
 *   cloud  real Graph API calls against a WhatsApp business phone number.
 *   vonage real calls to Vonage's Messages API, for its sandbox number or one of
 *          our own.
 *
 * See docs/whatsapp-integration.md.
 */

import { randomBytes } from "node:crypto";

export type WhatsAppMode = "mock" | "cloud" | "vonage";

export interface VonageConfig {
  /** The sandbox, or api.nexmo.com for a number of our own. */
  apiHost: string;
  apiKey: string;
  apiSecret: string;
  /** Signs inbound webhooks. Not the API secret. */
  signatureSecret?: string;
  /** Part of the webhook's url. Authenticates it when there is no signature secret. */
  webhookToken?: string;
  /** Our number, digits only. Messages are sent from it and to it. */
  number: string;
}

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
  /** Set in vonage mode, and only there. */
  vonage?: VonageConfig;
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

const VONAGE_SANDBOX_HOST = "messages-sandbox.nexmo.com";

/** Latest version used throughout Meta's current docs. Override per deployment. */
const DEFAULT_GRAPH_API_VERSION = "v27.0";

function env(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

function resolveMode(): WhatsAppMode {
  const explicit = env("WHATSAPP_MODE");
  if (explicit === "mock" || explicit === "cloud" || explicit === "vonage") return explicit;
  if (explicit !== undefined) {
    throw new Error(
      `WHATSAPP_MODE must be "mock", "cloud" or "vonage", received "${explicit}".`,
    );
  }
  // Infer: credentials present means someone meant to talk to Meta.
  return env("WHATSAPP_ACCESS_TOKEN") && env("WHATSAPP_PHONE_NUMBER_ID")
    ? "cloud"
    : "mock";
}

function requireEnv(mode: WhatsAppMode, names: readonly string[]): void {
  const missing = names.filter((name) => !env(name));
  if (missing.length > 0) {
    throw new Error(
      `WhatsApp ${mode} mode requires ${missing.join(", ")}. ` +
        `Set them in .env.local, or unset WHATSAPP_MODE to run against the mock transport.`,
    );
  }
}

/** The host gets our credentials, so a typo must not send them elsewhere. */
function vonageHost(): string {
  const host = env("VONAGE_API_HOST") ?? VONAGE_SANDBOX_HOST;
  if (!/^[a-z0-9-]+\.(nexmo|vonage)\.com$/.test(host)) {
    throw new Error(`VONAGE_API_HOST must be a host under nexmo.com or vonage.com, received "${host}".`);
  }
  return host;
}

function resolveVonage(): VonageConfig {
  requireEnv("vonage", [
    "VONAGE_API_KEY",
    "VONAGE_API_SECRET",
    "VONAGE_WHATSAPP_NUMBER",
  ]);
  const signatureSecret = env("VONAGE_SIGNATURE_SECRET");
  const webhookToken = env("VONAGE_WEBHOOK_TOKEN");
  // Never neither: anyone could then write to the agent in a guest's name.
  if (!signatureSecret && (webhookToken?.length ?? 0) < 32) {
    throw new Error(
      "WhatsApp vonage mode requires VONAGE_SIGNATURE_SECRET, or a VONAGE_WEBHOOK_TOKEN of at " +
        "least 32 characters (openssl rand -hex 32).",
    );
  }
  return {
    apiHost: vonageHost(),
    apiKey: env("VONAGE_API_KEY")!,
    apiSecret: env("VONAGE_API_SECRET")!,
    signatureSecret,
    webhookToken,
    number: env("VONAGE_WHATSAPP_NUMBER")!.replace(/\D/g, ""),
  };
}

/**
 * In vonage mode the server is public but may have no app secret. The mock one
 * is in this repository, so anyone could sign a message with it; a random one
 * still lets the simulator, in the same process, reach the Meta webhook.
 */
const SECRET_KEY = Symbol.for("arbio.whatsapp.simulator-secret");

function processSecret(): string {
  const scope = globalThis as typeof globalThis & { [SECRET_KEY]?: string };
  return (scope[SECRET_KEY] ??= randomBytes(32).toString("hex"));
}

export function resolveConfig(): WhatsAppConfig {
  const mode = resolveMode();

  if (mode === "cloud") {
    requireEnv("cloud", [
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_VERIFY_TOKEN",
      "WHATSAPP_APP_SECRET",
    ]);
  }
  const vonage = mode === "vonage" ? resolveVonage() : undefined;

  return {
    mode,
    graphApiVersion: env("WHATSAPP_GRAPH_API_VERSION") ?? DEFAULT_GRAPH_API_VERSION,
    phoneNumberId: env("WHATSAPP_PHONE_NUMBER_ID") ?? MOCK_DEFAULTS.phoneNumberId,
    accessToken: env("WHATSAPP_ACCESS_TOKEN") ?? MOCK_DEFAULTS.accessToken,
    verifyToken: env("WHATSAPP_VERIFY_TOKEN") ?? MOCK_DEFAULTS.verifyToken,
    appSecret:
      env("WHATSAPP_APP_SECRET") ?? (vonage ? processSecret() : MOCK_DEFAULTS.appSecret),
    displayPhoneNumber:
      vonage?.number ?? env("WHATSAPP_DISPLAY_PHONE_NUMBER") ?? MOCK_DEFAULTS.displayPhoneNumber,
    vonage,
  };
}

/**
 * True when the local simulator and its dev-only routes should be reachable.
 *
 * In cloud and vonage mode too, outside production: replies in a simulated conversation
 * always take the mock transport (see simulated.ts), so the simulator can run
 * next to the live number without messaging anyone.
 */
export function isSimulatorEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || env("WHATSAPP_MODE") === "mock";
}
