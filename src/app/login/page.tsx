/**
 * The way into the dashboard.
 *
 * Public by design — `src/proxy.ts` excludes this path from the gate, which
 * is why the page checks for itself whether there is anything to log in to.
 * Somebody already signed in, or a dev stack with no password set, is sent
 * straight on rather than shown a form that would do nothing.
 */

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  SESSION_COOKIE,
  dashboardPassword,
  hasValidSession,
  safeNextPath,
} from "@/lib/auth/session";

import { LoginForm } from "./login-form";

export const metadata = {
  title: "Log in · Arbio Support Agent",
};

/**
 * No static shell for this one.
 *
 * With `cacheComponents` on, a page that reads `cookies()` or `searchParams`
 * outside a Suspense boundary is an error — Next cannot prerender it. The
 * alternative is to stream the form in behind a fallback, which here would
 * mean showing a login form for a moment to somebody who is already signed
 * in and about to be redirected away. The page is three elements and one
 * cookie read; blocking on the server is the honest version.
 */
export const instant = false;

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const { next } = await searchParams;
  const target = safeNextPath(Array.isArray(next) ? next[0] : next);

  const password = dashboardPassword();
  const store = await cookies();
  if (!password || hasValidSession(store.get(SESSION_COOKIE)?.value, password)) {
    redirect(target);
  }

  return (
    <main className="flex min-h-full items-center justify-center bg-background px-4 py-12">
      <div className="w-full max-w-sm">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          Log in to your Arbio account
        </h1>
        <p className="mt-1.5 mb-6 text-sm text-muted-foreground">
          Enter your password to open the support dashboard.
        </p>
        <LoginForm next={target} />
      </div>
    </main>
  );
}
