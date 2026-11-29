"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  dashboardPassword,
  safeNextPath,
  sameSecret,
  sessionToken,
} from "@/lib/auth/session";

export interface SignInState {
  error?: string;
}

/**
 * Checks the password and, if it is right, sets the session cookie.
 *
 * The wrong password is answered with one message, whatever was wrong with
 * it. There is one password and no accounts, so there is nothing more
 * specific to say and nothing useful to tell somebody guessing.
 */
export async function signIn(
  _previous: SignInState,
  form: FormData,
): Promise<SignInState> {
  const password = dashboardPassword();
  if (!password) {
    return {
      error: "No password is set for this dashboard. Set DASHBOARD_PASSWORD.",
    };
  }

  const entered = form.get("password");
  if (typeof entered !== "string" || entered.length === 0) {
    return { error: "Enter your password." };
  }
  if (!sameSecret(entered, password)) {
    return { error: "That password is not right." };
  }

  const store = await cookies();
  store.set(SESSION_COOKIE, sessionToken(password), {
    httpOnly: true,
    sameSite: "lax",
    // Set over plain HTTP in development, where there is no certificate.
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });

  // Throws, so nothing after it runs.
  redirect(safeNextPath(form.get("next")));
}
