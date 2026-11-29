/**
 * Operator authentication gate for the dashboard and its API routes.
 *
 * Inbound WhatsApp webhooks (/api/whatsapp/webhook and /api/whatsapp/vonage)
 * are excluded here because they authenticate requests with provider-specific
 * cryptographic signatures (Meta HMAC-SHA256 / Vonage HS256 JWT).
 *
 * Configuration:
 *   DASHBOARD_PASSWORD  Required in production. Accepts HTTP Basic Auth
 *                       (for browsers) or `Authorization: Bearer <password>`
 *                       (for scripts / API clients).
 *   DASHBOARD_USERNAME  Optional Basic Auth username (default: "arbio").
 *
 * In local development (NODE_ENV !== "production"), leaving DASHBOARD_PASSWORD
 * unset allows frictionless local access. In production, an unset password
 * fails closed with 503 so an unauthenticated dashboard cannot be exposed.
 */

import { createHash, timingSafeEqual } from "node:crypto";

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const AUTH_REALM = 'Basic realm="Arbio Dashboard", charset="UTF-8"';

function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a, "utf8").digest();
  const right = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(left, right);
}

function isAuthorized(
  header: string | null,
  expectedUser: string,
  expectedPass: string,
): boolean {
  if (!header) return false;

  const bearer = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  if (bearer !== undefined) {
    return safeEqual(bearer, expectedPass);
  }

  const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header)?.[1];
  if (basic !== undefined) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const sep = decoded.indexOf(":");
    if (sep === -1) return false;
    const user = decoded.slice(0, sep);
    const pass = decoded.slice(sep + 1);
    const userOk = safeEqual(user, expectedUser);
    const passOk = safeEqual(pass, expectedPass);
    return userOk && passOk;
  }

  return false;
}

export function proxy(request: NextRequest): NextResponse {
  const password = process.env.DASHBOARD_PASSWORD?.trim();
  const username = process.env.DASHBOARD_USERNAME?.trim() || "arbio";

  if (!password) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json(
        {
          error:
            "Dashboard authentication is not configured. Set DASHBOARD_PASSWORD.",
        },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    return NextResponse.next();
  }

  if (isAuthorized(request.headers.get("authorization"), username, password)) {
    return NextResponse.next();
  }

  const headers = {
    "www-authenticate": AUTH_REALM,
    "cache-control": "no-store",
  };

  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  return new NextResponse("Unauthorized", { status: 401, headers });
}

export const config = {
  matcher: [
    /*
     * Protect all pages and API routes except:
     * - /api/whatsapp/webhook (authenticated by Meta signature / verify token)
     * - /api/whatsapp/vonage  (authenticated by Vonage JWT / webhook token)
     * - Next.js static assets and favicon
     */
    "/((?!api/whatsapp/webhook(?:/|$)|api/whatsapp/vonage(?:/|$)|_next/static|_next/image|favicon\\.ico$).*)",
  ],
};
