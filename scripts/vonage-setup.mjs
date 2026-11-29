/**
 * Checks that this backend can talk to Vonage, and Vonage to it.
 *
 *   npm run vonage:setup                    check the credentials
 *   npm run vonage:setup -- <public URL>    and the webhook, from outside
 *
 * It changes nothing and no message reaches anyone. The webhook itself has to be entered
 * by hand, because Vonage offers no API for the sandbox's.
 *
 * See docs/whatsapp-integration.md for the steps around it.
 */

import { createHash, createHmac, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

/** Same order as Next: .env.local wins, and neither overrides the shell. */
for (const file of [".env.local", ".env"]) if (existsSync(file)) process.loadEnvFile(file);

const WEBHOOK_PATH = "/api/whatsapp/webhook";
const SANDBOX = "messages-sandbox.nexmo.com";
const ALLOW_PUBLIC = "--allow-public-dashboard";

class SetupError extends Error {}

function fail(message) {
  throw new SetupError(message);
}

const ok = (message) => console.log(`  ok    ${message}`);
const warn = (message) => console.log(`  warn  ${message}`);

function required(name, where) {
  const value = process.env[name]?.trim();
  if (!value) fail(`${name} is not set. Copy it from ${where} into .env.local.`);
  return value;
}

/**
 * A message nobody can get, so that Vonage has to judge the credentials first.
 * The sandbox refuses a recipient who never joined, here its own number. It
 * cannot be an empty message: that gets "Monthly Limit Hit", true or not.
 */
async function checkCredentials(host, apiKey, apiSecret, number) {
  // Before anything is sent: a key of another service must not reach Vonage.
  if (!/^[a-z0-9]{8}$/i.test(apiKey)) {
    fail(`VONAGE_API_KEY has ${apiKey.length} characters; a Vonage API key has 8 letters and digits.`);
  }
  if (apiSecret.length < 8 || apiSecret.length > 25) {
    fail(`VONAGE_API_SECRET has ${apiSecret.length} characters; a Vonage API secret has 8 to 25.`);
  }
  const sandbox = host === SANDBOX;
  const response = await fetch(`https://${host}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Basic ${Buffer.from(`${apiKey}:${apiSecret}`).toString("base64")}`,
    },
    body: JSON.stringify(
      sandbox
        ? { channel: "whatsapp", message_type: "text", from: number, to: number, text: "setup check" }
        : {},
    ),
  });
  const text = await response.text();
  if (response.status === 401) fail("Vonage rejected VONAGE_API_KEY or VONAGE_API_SECRET.");
  const expected = sandbox
    ? response.status === 403 && text.includes("not whitelisted")
    : response.status === 422;
  if (!expected) fail(`${host} answered HTTP ${response.status}: ${text.slice(0, 200)}`);
  ok(`${host} accepts the API key and secret`);
}

function webhookUrl(input) {
  let url;
  try {
    url = new URL(input.includes("://") ? input : `https://${input}`);
  } catch {
    fail(`"${input}" is not a URL.`);
  }
  if (url.protocol !== "https:") fail("Use an https URL.");
  return new URL(WEBHOOK_PATH, url.origin);
}

/** Signs a body as Vonage does. */
function token(body, apiKey, signatureSecret) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const head = encode({ alg: "HS256", typ: "JWT" });
  const payload = encode({
    iat: Math.floor(Date.now() / 1000),
    jti: randomUUID(),
    iss: "Vonage",
    payload_hash: createHash("sha256").update(body).digest("hex"),
    api_key: apiKey,
  });
  const signature = createHmac("sha256", signatureSecret)
    .update(`${head}.${payload}`)
    .digest("base64url");
  return `${head}.${payload}.${signature}`;
}

/** A genuine payload the app ignores shows that it runs, and with these secrets. */
async function checkWebhook(url, apiKey, signatureSecret) {
  const body = JSON.stringify({ channel: "setup-check" });
  const bare = new URL(url.pathname, url.origin);
  const post = (target, headers) =>
    fetch(target, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    }).catch((cause) =>
      fail(`${bare} is not reachable: ${cause.cause?.message ?? cause.message}. Is the tunnel up?`),
    );

  const genuine = await post(
    url,
    signatureSecret && { authorization: `Bearer ${token(body, apiKey, signatureSecret)}` },
  );
  if (genuine.status === 403) {
    fail("The app did not accept the secret. Restart the server, then run this again.");
  }
  if (genuine.status !== 200) {
    fail(`${bare} answered HTTP ${genuine.status}. Is the app running, with WHATSAPP_MODE=vonage?`);
  }
  if ((await post(bare)).status !== 403) fail(`${bare} accepts anyone's messages.`);
  ok(`${bare} accepts Vonage's messages, and only those`);
}

/** The dashboard and its API have no login; see whatsapp-setup.mjs. */
async function checkExposure(url) {
  const probe = new URL("/api/conversations", url);
  const response = await fetch(probe, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
  if (response.status !== 200) return ok("only the webhook is public");
  if (process.argv.includes(ALLOW_PUBLIC)) {
    return warn(`the dashboard and every transcript are public at ${url.origin}`);
  }
  fail(
    `${probe} is public. Anyone with the URL can read every guest conversation and send\n` +
      `WhatsApp messages as Arbio. Expose only ${WEBHOOK_PATH}, for example:\n\n` +
      `    tailscale funnel --bg --set-path=${WEBHOOK_PATH} http://127.0.0.1:3000${WEBHOOK_PATH}\n\n` +
      `To accept that, for a demo with no real guests, add ${ALLOW_PUBLIC}.`,
  );
}

async function main() {
  const settings = "https://dashboard.nexmo.com/settings";
  const apiKey = required("VONAGE_API_KEY", settings);
  const apiSecret = required("VONAGE_API_SECRET", settings);
  const signatureSecret = process.env.VONAGE_SIGNATURE_SECRET?.trim();
  const webhookToken = process.env.VONAGE_WEBHOOK_TOKEN?.trim();
  if (!signatureSecret && !webhookToken) required("VONAGE_SIGNATURE_SECRET", settings);
  const number = required("VONAGE_WHATSAPP_NUMBER", "the sandbox page").replace(/\D/g, "");
  const host = process.env.VONAGE_API_HOST || SANDBOX;

  await checkCredentials(host, apiKey, apiSecret, number);
  if (process.env.WHATSAPP_MODE !== "vonage") {
    warn(`WHATSAPP_MODE is ${process.env.WHATSAPP_MODE ?? "not set"}; set it to vonage`);
  }

  const target = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (!target) {
    console.log(
      `\nNext: start the server, expose ${WEBHOOK_PATH}, and run\n` +
        "    npm run vonage:setup -- https://<public host>\n",
    );
    return;
  }

  const url = webhookUrl(target);
  if (!signatureSecret) {
    url.searchParams.set("token", webhookToken);
    warn("no VONAGE_SIGNATURE_SECRET; the webhook is protected by the token in its url");
  }
  await checkWebhook(url, apiKey, signatureSecret);
  await checkExposure(url);

  console.log(
    "\nEnter this as both the Inbound and the Status URL, with HTTP POST:\n" +
      `    ${url}\n` +
      (host === SANDBOX
        ? "  at https://dashboard.nexmo.com/messages/sandbox, and join the sandbox there.\n"
        : "  in the Vonage application the number is linked to.\n") +
      `\nThen message the bot: https://wa.me/${number}\n`,
  );
}

main().catch((cause) => {
  console.error(`\n  ${cause instanceof SetupError ? cause.message : cause.stack}\n`);
  process.exitCode = 1;
});
