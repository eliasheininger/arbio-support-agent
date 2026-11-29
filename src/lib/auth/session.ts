/**
 * The operator session: one password, one cookie.
 *
 * There is no user table and no identity provider. The dashboard is an
 * internal tool behind a single shared password, so a session is only ever
 * the answer to "did whoever is holding this cookie type the password".
 *
 * The cookie carries an HMAC of a fixed label, keyed by the password itself.
 * That means no session store to keep and nothing to clean up: a cookie is
 * valid exactly while it matches the password currently configured, so
 * rotating DASHBOARD_PASSWORD signs everybody out. It is not a bearer of the
 * password — the password cannot be recovered from it.
 *
 * Server only: every function here reads the password out of the environment.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "arbio_session";

/** Thirty days. Long enough that an operator is not logging in every shift. */
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

/** What the cookie commits to. Bumped only if the scheme itself changes. */
const LABEL = "arbio.dashboard.session.v1";

export function dashboardPassword(): string | undefined {
  const password = process.env.DASHBOARD_PASSWORD?.trim();
  return password ? password : undefined;
}

/**
 * Compares two secrets without leaking their length or a prefix through
 * timing. Hashing first makes both sides the same size, which is what
 * timingSafeEqual needs.
 */
export function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

export function sessionToken(password: string): string {
  return createHmac("sha256", password).update(LABEL).digest("hex");
}

export function hasValidSession(
  cookieValue: string | undefined,
  password: string,
): boolean {
  if (!cookieValue) return false;
  return sameSecret(cookieValue, sessionToken(password));
}

/**
 * `Authorization: Bearer <password>`, for scripts and tests.
 *
 * Kept because the dashboard's API routes are the only way to drive the thing
 * from a terminal, and a script cannot work a login form.
 */
export function hasBearerPassword(
  header: string | null,
  password: string,
): boolean {
  const token = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
  if (token === undefined) return false;
  return sameSecret(token, password);
}

/**
 * Where to go after signing in.
 *
 * Only a path on this site: a `next` parameter is attacker-supplied, and
 * "//evil.example" or "https://evil.example" would otherwise turn our login
 * form into an open redirect.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}
