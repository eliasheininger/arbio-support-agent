import { Check, TriangleAlert } from "lucide-react";
import { cn } from "cn";

import type { ActionExecutor } from "@/lib/domain/types";

/**
 * How far along the work is.
 *
 *   waiting  a plain mark: this is whose side the thing is on
 *   running  the same mark, pulsing: it is happening now
 *   done     a filled tick, in neutral — finished work needs no colour
 *   failed   the destructive triangle, which outranks both hues
 */
export type ActorState = "waiting" | "running" | "done" | "failed";

const ACCENT: Record<ActionExecutor, string> = {
  human: "bg-human",
  agent: "bg-agent",
};

/**
 * The mark that says whose move something is: orange for a person, blue for
 * the agent. See the token block in globals.css for the rule it enforces.
 *
 * Every orange and blue dot on the screen comes from here — the one on a task
 * row, the one on a pinned card, the one in the conversation list — so they
 * cannot drift into three slightly different oranges meaning three slightly
 * different things. The dot is decoration; callers own the words beside it,
 * because a colour nobody can name is not a signal.
 */
export function ActorDot({
  actor,
  state = "waiting",
  className,
}: {
  actor: ActionExecutor;
  state?: ActorState;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center",
        className,
      )}
    >
      {state === "failed" ? (
        <TriangleAlert className="size-3.5 text-destructive" />
      ) : state === "done" ? (
        <span className="flex size-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <Check className="size-2" strokeWidth={4} />
        </span>
      ) : (
        <span className="relative flex size-2">
          {state === "running" && (
            <span
              className={cn(
                "absolute inline-flex size-full rounded-full opacity-75 motion-safe:animate-ping",
                ACCENT[actor],
              )}
            />
          )}
          <span
            className={cn(
              "relative inline-flex size-2 rounded-full",
              ACCENT[actor],
            )}
          />
        </span>
      )}
    </span>
  );
}

/**
 * The dot with its words beside it — "Needs your approval".
 *
 * The words stay grey. The colour belongs to the dot alone: tinting the text
 * as well made every eyebrow shout, and it was the dot that did the work.
 */
export function ActorTag({
  actor,
  state,
  className,
  children,
}: {
  actor: ActionExecutor;
  state?: ActorState;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <p
      className={cn(
        "flex items-center gap-1.5 text-xs leading-4 font-medium text-label",
        className,
      )}
    >
      <ActorDot actor={actor} state={state} />
      {children}
    </p>
  );
}
