/**
 * WhatsApp configuration and mode resolution.
 *
 * The app talks to WhatsApp through Vonage's Messages API. Two transports exist:
 *
 *   mock    no network. Outbound messages are recorded and shown in the local
 *           simulator. This is the default, so the app runs with no credentials
 *           and no phone number.
 *   vonage  real calls, for Vonage's sandbox number or one of our own.
 *
 * The wire format is identical in both modes — only the transport differs.
 * See docs/whatsapp-integration.md.
 */

export type WhatsAppMode = "mock" | "vonage";

export interface WhatsAppConfig {
  mode: WhatsAppMode;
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

/**
 * Stand-in values for mock mode so the app runs with an empty .env.local.
 *
 * These are deliberately obvious. `resolveConfig` refuses to start in vonage
 * mode without real values, so a placeholder can never reach Vonage.
 */
const MOCK_DEFAULTS = {
  apiKey: "mockmock",
  apiSecret: "mock-api-secret",
  signatureSecret: "mock-signature-secret",
  number: "15550000000",
} as const;

const SANDBOX_HOST = "messages-sandbox.nexmo.com";

/** Below this, a token in a url could be guessed. */
const MIN_TOKEN_LENGTH = 32;

function env(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function resolveMode(): WhatsAppMode {
  const explicit = env("WHATSAPP_MODE");
  if (explicit === "mock" || explicit === "vonage") return explicit;
  if (explicit !== undefined) {
    throw new Error(
      `WHATSAPP_MODE must be "mock" or "vonage", received "${explicit}".` +
        (explicit === "cloud" ? " Meta's Cloud API was replaced by Vonage." : ""),
    );
  }
  // Infer: credentials present means someone meant to talk to Vonage.
  return env("VONAGE_API_KEY") && env("VONAGE_WHATSAPP_NUMBER") ? "vonage" : "mock";
}

/** The host gets our credentials, so a typo must not send them elsewhere. */
function resolveHost(): string {
  const host = env("VONAGE_API_HOST") ?? SANDBOX_HOST;
  if (!/^[a-z0-9-]+\.(nexmo|vonage)\.com$/.test(host)) {
    throw new Error(
      `VONAGE_API_HOST must be a host under nexmo.com or vonage.com, received "${host}".`,
    );
  }
  return host;
}

export function resolveConfig(): WhatsAppConfig {
  const mode = resolveMode();
  const webhookToken = env("VONAGE_WEBHOOK_TOKEN");
  let signatureSecret = env("VONAGE_SIGNATURE_SECRET");

  if (mode === "vonage") {
    const missing = ["VONAGE_API_KEY", "VONAGE_API_SECRET", "VONAGE_WHATSAPP_NUMBER"].filter(
      (name) => !env(name),
    );
    if (missing.length > 0) {
      throw new Error(
        `WhatsApp vonage mode requires ${missing.join(", ")}. ` +
          `Set them in .env.local, or unset WHATSAPP_MODE to run against the mock transport.`,
      );
    }
    // Never neither: anyone could then write to the agent in a guest's name.
    if (!signatureSecret && (webhookToken?.length ?? 0) < MIN_TOKEN_LENGTH) {
      throw new Error(
        "WhatsApp vonage mode requires VONAGE_SIGNATURE_SECRET, or a VONAGE_WEBHOOK_TOKEN of at " +
          `least ${MIN_TOKEN_LENGTH} characters (openssl rand -hex 32).`,
      );
    }
  } else {
    signatureSecret ??= MOCK_DEFAULTS.signatureSecret;
  }

  return {
    mode,
    apiHost: resolveHost(),
    apiKey: env("VONAGE_API_KEY") ?? MOCK_DEFAULTS.apiKey,
    apiSecret: env("VONAGE_API_SECRET") ?? MOCK_DEFAULTS.apiSecret,
    signatureSecret,
    webhookToken,
    number: (env("VONAGE_WHATSAPP_NUMBER") ?? MOCK_DEFAULTS.number).replace(/\D/g, ""),
  };
}

/**
 * True when the local simulator and its dev-only routes should be reachable.
 *
 * In vonage mode too, outside production: replies in a simulated conversation
 * always take the mock transport (see simulated.ts), so the simulator can run
 * next to the live number without messaging anyone.
 */
export function isSimulatorEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || env("WHATSAPP_MODE") === "mock";
}
