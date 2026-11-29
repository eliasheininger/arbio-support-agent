/**
 * Operator authentication gate for the dashboard and its API routes.
 *
 * Browsers get a login page and a session cookie. Scripts send
 * `Authorization: Bearer <password>`. There is no Basic Auth: the browser's
 * own credential dialog was the only thing standing in front of the
 * dashboard, and it cannot be styled, cannot say which product it belongs to,
 * and cannot be dismissed without closing the tab.
 *
 * Inbound WhatsApp webhooks (/api/whatsapp/webhook and /api/whatsapp/vonage)
 * are excluded here because they authenticate requests with provider-specific
 * cryptographic signatures (Meta HMAC-SHA256 / Vonage HS256 JWT). /login is
 * excluded for the obvious reason.
 *
 * Configuration:
 *   DASHBOARD_PASSWORD  Required in production. The one password an operator
 *                       types on /login, and the bearer token for scripts.
 *
 * In local development (NODE_ENV !== "production"), leaving DASHBOARD_PASSWORD
 * unset allows frictionless local access. In production, an unset password
 * fails closed with 503 so an unauthenticated dashboard cannot be exposed.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import {
  SESSION_COOKIE,
  dashboardPassword,
  hasBearerPassword,
  hasValidSession,
} from "@/lib/auth/session";

const NO_STORE = { "cache-control": "no-store" };

export function proxy(request: NextRequest): NextResponse {
  const password = dashboardPassword();

  if (!password) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json(
        {
          error:
            "Dashboard authentication is not configured. Set DASHBOARD_PASSWORD.",
        },
        { status: 503, headers: NO_STORE },
      );
    }
    return NextResponse.next();
  }

  const signedIn =
    hasValidSession(request.cookies.get(SESSION_COOKIE)?.value, password) ||
    hasBearerPassword(request.headers.get("authorization"), password);
  if (signedIn) return NextResponse.next();

  // An API client gets an answer it can read. Redirecting a fetch() to an
  // HTML login page would surface as a JSON parse error somewhere else.
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }

  const login = new URL("/login", request.url);
  const { pathname, search } = request.nextUrl;
  if (pathname !== "/") login.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(login, { headers: NO_STORE });
}

export const config = {
  matcher: [
    /*
     * Protect all pages and API routes except:
     * - /login                (the way back in)
     * - /api/whatsapp/webhook (authenticated by Meta signature / verify token)
     * - /api/whatsapp/vonage  (authenticated by Vonage JWT / webhook token)
     * - Next.js static assets and favicon
     */
    "/((?!login(?:/|$)|api/whatsapp/webhook(?:/|$)|api/whatsapp/vonage(?:/|$)|_next/static|_next/image|favicon\\.ico$).*)",
  ],
};
