/**
 * Connects this backend to a WhatsApp number.
 *
 *   npm run whatsapp:setup                    fill in .env from the Meta token
 *   npm run whatsapp:setup -- <public URL>    and point Meta's webhook at it
 *
 * Needs only WHATSAPP_ACCESS_TOKEN and WHATSAPP_APP_SECRET. Everything else is
 * looked up from them or generated. Safe to run again: it fills in what is
 * missing, never changes a value that is set, and registering twice is a no-op.
 *
 * See docs/whatsapp-integration.md for the steps around it.
 */

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

/** Same order as Next: .env.local wins, and neither overrides the shell. */
const ENV_FILES = [".env.local", ".env"].filter((file) => existsSync(file));
for (const file of ENV_FILES) process.loadEnvFile(file);

const GRAPH = `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_API_VERSION || "v27.0"}`;
const WEBHOOK_PATH = "/api/whatsapp/webhook";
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

/** Calls the Graph API. Parameters go in the body or query, the token in a header. */
async function graph(method, path, token, params = {}) {
  const search = new URLSearchParams(params);
  const response = await fetch(
    `${GRAPH}${path}${method === "GET" && search.size > 0 ? `?${search}` : ""}`,
    {
      method,
      headers: { authorization: `Bearer ${token}` },
      body: method === "POST" ? search : undefined,
    },
  );
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.error) {
    const error = body.error ?? {};
    throw new Error(
      `${method} ${path}: ${error.message ?? `HTTP ${response.status}`}${error.code ? ` (code ${error.code})` : ""}`,
    );
  }
  return body;
}

/* 1. The app the token belongs to ------------------------------------------ */

async function inspectToken(accessToken, appSecret) {
  const app = await graph("GET", "/app", accessToken).catch((cause) =>
    fail(`Meta rejected WHATSAPP_ACCESS_TOKEN. ${cause.message}`),
  );
  const appToken = `${app.id}|${appSecret}`;

  const { data } = await graph("GET", "/debug_token", appToken, {
    input_token: accessToken,
  }).catch((cause) =>
    fail(`WHATSAPP_APP_SECRET does not belong to the app "${app.name}" (${app.id}). ${cause.message}`),
  );
  if (!data.is_valid) fail("WHATSAPP_ACCESS_TOKEN is no longer valid. Generate a new one.");
  ok(`app "${app.name}" (${app.id}), token and secret match`);

  const missing = ["whatsapp_business_messaging", "whatsapp_business_management"].filter(
    (scope) => !data.scopes?.includes(scope),
  );
  if (missing.length > 0) fail(`The token lacks the permission ${missing.join(" and ")}.`);

  if (data.expires_at) {
    warn(
      `the token expires ${new Date(data.expires_at * 1000).toLocaleString()}; ` +
        "use a system user token to keep the bot running past that",
    );
  }

  const accounts = new Set(
    (data.granular_scopes ?? [])
      .filter((entry) => entry.scope === "whatsapp_business_management")
      .flatMap((entry) => entry.target_ids ?? []),
  );
  // A token granted for every account lists none, so it has to be named.
  if (process.env.WHATSAPP_BUSINESS_ACCOUNT_ID) {
    accounts.clear();
    accounts.add(process.env.WHATSAPP_BUSINESS_ACCOUNT_ID);
  }
  if (accounts.size === 0) {
    fail(
      "The token does not say which WhatsApp Business Account it is for. Set " +
        "WHATSAPP_BUSINESS_ACCOUNT_ID (App Dashboard -> WhatsApp -> API Setup).",
    );
  }
  return { appId: app.id, appToken, accounts: [...accounts] };
}

/* 2. The number ------------------------------------------------------------ */

async function findNumber(accessToken, accounts) {
  const numbers = [];
  for (const account of accounts) {
    const { data } = await graph("GET", `/${account}/phone_numbers`, accessToken, {
      fields: "id,display_phone_number,verified_name",
    });
    for (const number of data) numbers.push({ ...number, account });
  }

  const wanted = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const matches = wanted ? numbers.filter((number) => number.id === wanted) : numbers;
  if (matches.length === 1) {
    const [number] = matches;
    ok(`number ${number.display_phone_number} "${number.verified_name}" (${number.id})`);
    return number;
  }

  const list = numbers.map((n) => `    ${n.id}  ${n.display_phone_number}  ${n.verified_name}`).join("\n");
  if (numbers.length === 0) fail("The WhatsApp Business Account has no phone number yet.");
  if (wanted) fail(`WHATSAPP_PHONE_NUMBER_ID=${wanted} is not one of the token's numbers:\n${list}`);
  fail(`The token has several numbers. Set WHATSAPP_PHONE_NUMBER_ID to one of:\n${list}`);
}

/**
 * Whether Meta lets the number send. A blocked account still receives messages
 * and accepts replies, then fails each one later (131031), so nothing else here
 * would notice.
 */
async function checkCanSend(accessToken, number) {
  const { health_status: health } = await graph("GET", `/${number.id}`, accessToken, {
    fields: "health_status",
  });
  if (health?.can_send_message === "AVAILABLE") {
    ok("Meta lets the number send");
    return true;
  }
  warn(`Meta reports sending as ${health?.can_send_message ?? "unknown"}:`);
  for (const entity of health?.entities ?? []) {
    if (entity.can_send_message === "AVAILABLE") continue;
    for (const error of entity.errors ?? []) {
      console.log(`          ${entity.entity_type} ${error.error_code}: ${error.error_description}`);
      console.log(`            ${error.possible_solution}`);
    }
  }
  return health?.can_send_message !== "BLOCKED";
}

/* 3. The env file ---------------------------------------------------------- */

/** The file that already holds the token, so the credentials stay together. */
function credentialsFile() {
  return (
    ENV_FILES.find((file) => /^\s*WHATSAPP_ACCESS_TOKEN=./m.test(readFileSync(file, "utf8"))) ??
    ".env.local"
  );
}

function fillEnv(values) {
  const missing = Object.entries(values).filter(([name]) => !process.env[name]);
  if (missing.length === 0) return;

  const file = credentialsFile();
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = missing.map(([name, value]) => `${name}=${value}\n`).join("");
  appendFileSync(file, `${current && !current.endsWith("\n") ? "\n" : ""}${lines}`);

  for (const [name, value] of missing) process.env[name] = value;
  ok(`added to ${file}: ${missing.map(([name]) => name).join(", ")}`);
  return file;
}

/* 4. The webhook ----------------------------------------------------------- */

function webhookUrl(input) {
  let url;
  try {
    url = new URL(input.includes("://") ? input : `https://${input}`);
  } catch {
    fail(`"${input}" is not a URL.`);
  }
  if (url.protocol !== "https:") fail("Meta only calls https URLs.");
  return new URL(WEBHOOK_PATH, url.origin);
}

/** Plays Meta's handshake first, so a problem shows up here with its reason. */
async function checkWebhook(url, verifyToken) {
  const challenge = randomBytes(8).toString("hex");
  const probe = new URL(url);
  probe.searchParams.set("hub.mode", "subscribe");
  probe.searchParams.set("hub.verify_token", verifyToken);
  probe.searchParams.set("hub.challenge", challenge);

  let response;
  try {
    response = await fetch(probe, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
  } catch (cause) {
    fail(`${url} is not reachable: ${cause.cause?.message ?? cause.message}. Is the tunnel up?`);
  }
  if (response.status === 403) {
    fail(
      "The app rejected the verify token. It is probably still running with the old " +
        "environment: restart the server, then run this again.",
    );
  }
  if (response.status !== 200 || (await response.text()) !== challenge) {
    fail(`${url} answered HTTP ${response.status} instead of the challenge. Is the app running?`);
  }
  ok(`${url} answers the handshake`);
}

/**
 * The dashboard and its API have no login. A tunnel to the whole app would let
 * anyone who has the URL read every transcript and send messages as Arbio.
 */
async function checkExposure(url) {
  const probe = new URL("/api/conversations", url);
  const response = await fetch(probe, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
  if (response.status !== 200) {
    ok("only the webhook is public");
    return;
  }
  if (process.argv.includes(ALLOW_PUBLIC)) {
    warn(`the dashboard and every transcript are public at ${url.origin}`);
    return;
  }
  fail(
    `${probe} is public. Anyone with the URL can read every guest conversation and send\n` +
      `WhatsApp messages as Arbio. Expose only ${WEBHOOK_PATH}, for example:\n\n` +
      `    tailscale funnel --bg --set-path=${WEBHOOK_PATH} http://127.0.0.1:3000${WEBHOOK_PATH}\n\n` +
      `To accept that, for a demo with no real guests, add ${ALLOW_PUBLIC}.`,
  );
}

async function register({ url, appId, appToken, account, accessToken, verifyToken }) {
  // Where the app's webhooks go. Meta calls the handshake while this runs.
  try {
    await graph("POST", `/${appId}/subscriptions`, appToken, {
      object: "whatsapp_business_account",
      callback_url: url.href,
      verify_token: verifyToken,
      fields: "messages",
      include_values: "true",
    });
    ok("webhook registered for the messages field");
  } catch (cause) {
    fail(
      `Meta did not accept the webhook. ${cause.message}\n` +
        "  Enter it by hand instead, in App Dashboard -> WhatsApp -> Configuration:\n" +
        `    Callback URL   ${url.href}\n` +
        "    Verify token   the value of WHATSAPP_VERIFY_TOKEN\n" +
        "  and subscribe to the messages field. Then run this again.",
    );
  }

  // Which account's messages the app receives. Without it the webhook verifies
  // and then stays silent, which looks like a bug in our code and is not.
  await graph("POST", `/${account}/subscribed_apps`, accessToken);
  const { data } = await graph("GET", `/${account}/subscribed_apps`, accessToken);
  const subscribed = data.some((entry) => entry.whatsapp_business_api_data?.id === appId);
  if (!subscribed) fail(`Meta does not list the app as subscribed to account ${account}.`);
  ok(`subscribed to WhatsApp Business Account ${account}`);
}

/* -------------------------------------------------------------------------- */

async function main() {
  const accessToken = required(
    "WHATSAPP_ACCESS_TOKEN",
    "App Dashboard -> WhatsApp -> API Setup -> Generate access token",
  );
  const appSecret = required("WHATSAPP_APP_SECRET", "App Dashboard -> App settings -> Basic");
  if (process.env.WHATSAPP_MODE === "mock") {
    fail("WHATSAPP_MODE=mock is set. Remove it, or set it to cloud.");
  }

  const { appId, appToken, accounts } = await inspectToken(accessToken, appSecret);
  const number = await findNumber(accessToken, accounts);
  const canSend = await checkCanSend(accessToken, number);
  const digits = number.display_phone_number.replace(/\D/g, "");

  const changed = fillEnv({
    WHATSAPP_MODE: "cloud",
    WHATSAPP_PHONE_NUMBER_ID: number.id,
    WHATSAPP_DISPLAY_PHONE_NUMBER: digits,
    WHATSAPP_VERIFY_TOKEN: randomBytes(24).toString("hex"),
  });
  if (changed) warn("restart the server so it picks up the new values");

  const target = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
  if (!target) {
    console.log(
      `\nNext: start the server, expose ${WEBHOOK_PATH}, and run\n` +
        "    npm run whatsapp:setup -- https://<public host>\n",
    );
    return;
  }

  const url = webhookUrl(target);
  await checkWebhook(url, process.env.WHATSAPP_VERIFY_TOKEN);
  await checkExposure(url);
  await register({
    url,
    appId,
    appToken,
    account: number.account,
    accessToken,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
  });

  if (!canSend) {
    fail("The webhook is connected and messages arrive, but Meta blocks every reply. See above.");
  }
  console.log(`\nThe bot is live. Message it: https://wa.me/${digits}\n`);
}

main().catch((cause) => {
  console.error(`\n  ${cause instanceof SetupError ? cause.message : cause.stack}\n`);
  process.exitCode = 1;
});
