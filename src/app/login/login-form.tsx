"use client";

/**
 * The login form: one password field and a button.
 *
 * The field is ReUI's input group — a lock in the leading addon, a show/hide
 * toggle in the trailing one — so it looks like the rest of the dashboard
 * rather than like the browser's credential dialog it replaces.
 */

import { Eye, EyeOff, Lock } from "lucide-react";
import { useActionState, useState } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";

import { signIn, type SignInState } from "./actions";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<SignInState, FormData>(
    signIn,
    {},
  );
  const [visible, setVisible] = useState(false);

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />

      <Field>
        <FieldLabel htmlFor="password">Password</FieldLabel>
        <InputGroup className="h-10">
          <InputGroupAddon>
            <Lock className="size-4 text-muted-foreground" />
          </InputGroupAddon>
          <InputGroupInput
            id="password"
            name="password"
            type={visible ? "text" : "password"}
            autoComplete="current-password"
            placeholder="Enter your password"
            aria-invalid={state.error ? true : undefined}
            // The only field on the page, and the page exists to be typed in.
            autoFocus
            required
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              aria-label={visible ? "Hide password" : "Show password"}
              aria-pressed={visible}
              onClick={() => setVisible(!visible)}
            >
              {visible ? (
                <EyeOff className="size-4 text-muted-foreground" />
              ) : (
                <Eye className="size-4 text-muted-foreground" />
              )}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {state.error && <FieldError>{state.error}</FieldError>}
      </Field>

      <Button type="submit" size="lg" disabled={pending} className="w-full">
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
