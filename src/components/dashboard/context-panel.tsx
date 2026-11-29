"use client";

import * as React from "react";
import {
  CalendarDays,
  Check,
  House,
  TriangleAlert,
  UserRound,
  X,
} from "lucide-react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ActiveAction, AgentStep, Conversation } from "@/lib/domain/types";
import { timeOf } from "@/lib/time";

const PANEL =
  "rounded-md border border-border bg-card ring-0 gap-3 [--card-spacing:--spacing(4.5)]";

/**
 * The right pane: what the operator needs to judge the conversation without
 * opening another system — which flat, which guest, and what the agent has
 * actually done so far.
 */
export function ContextPanel({
  conversation,
  onCompleteAction,
  onTakeOverAction,
  onCancelAction,
}: {
  conversation: Conversation;
  onCompleteAction: (actionId: string, update: string) => void;
  onTakeOverAction: (actionId: string) => void;
  onCancelAction: (actionId: string, reason: string) => void;
}) {
  const { details, steps, activeActions } = conversation;

  // Only a task still waiting on a person belongs in "Needs you". Everything
  // else — what the agent is doing, and anything already finished by either
  // of them — is just the case history, under "Tasks". A human task that has
  // been done is not the agent's work, so the heading cannot claim it is.
  const yourTasks = activeActions.filter(
    (action) => action.executor === "human" && action.status === "in_progress",
  );
  const agentWork = activeActions.filter(
    (action) =>
      !(action.executor === "human" && action.status === "in_progress"),
  );

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-4 py-5 pr-6 pl-3">
        {/* Work waiting on a person is not the same as work in flight, and
            drawing them the same way is how a to-do gets mistaken for a
            progress bar and nobody picks up the phone. */}
        {yourTasks.length > 0 && (
          <Card className={cn(PANEL)}>
            <CardHeader>
              <CardTitle className="truncate text-sm leading-6 font-medium text-label">
                Needs you
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {yourTasks.map((action) => (
                <ActionRow
                  key={action.id}
                  action={action}
                  onComplete={onCompleteAction}
                  onTakeOver={onTakeOverAction}
                  onCancel={onCancelAction}
                />
              ))}
            </CardContent>
          </Card>
        )}

        {agentWork.length > 0 && (
          <Card className={cn(PANEL)}>
            <CardHeader>
              <CardTitle className="truncate text-sm leading-6 font-medium text-label">
                Tasks
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {agentWork.map((action) => (
                <ActionRow
                  key={action.id}
                  action={action}
                  onComplete={onCompleteAction}
                  onTakeOver={onTakeOverAction}
                  onCancel={onCancelAction}
                />
              ))}
            </CardContent>
          </Card>
        )}

        <Card className={cn(PANEL)}>
          <CardHeader>
            <CardTitle className="truncate text-sm leading-6 font-medium text-label">
              Details
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <DetailRow icon={House} label="Property" value={details.property} />
            <DetailRow
              icon={UserRound}
              label="Guest"
              value={details.tenantName}
            />
            <DetailRow
              icon={CalendarDays}
              label="Stay"
              value={details.checkInOut}
            />
          </CardContent>
        </Card>

        <Card className={cn(PANEL)}>
          <CardHeader>
            <CardTitle className="truncate text-sm leading-6 font-medium text-label">
              Agent Activity
            </CardTitle>
          </CardHeader>
          <CardContent>
            {steps.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No agent actions yet.
              </p>
            ) : (
              <ol className="flex flex-col gap-2">
                {steps.map((step) => (
                  <StepRow key={step.id} step={step} />
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  );
}

/**
 * One tool call in the Agent Activity panel.
 *
 * Uses the present-tense title with a spinning ring while running, then flips
 * to the past-tense title with a filled check once finished.
 */
function StepRow({ step }: { step: AgentStep }) {
  const isRunning = step.status === "running";
  const isError = step.status === "error";
  const title = isRunning ? step.runningTitle : step.doneTitle;
  const stateLabel = isRunning
    ? "in progress"
    : isError
      ? "failed"
      : "done";

  return (
    <li className="flex items-start gap-2.5 py-0.5">
      <span
        aria-hidden
        className={cn(
          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full",
          isRunning &&
            "border-[1.5px] border-muted-foreground/25 border-t-foreground motion-safe:animate-spin",
          step.status === "done" && "bg-primary text-primary-foreground",
        )}
      >
        {step.status === "done" && (
          <Check className="size-2.5" strokeWidth={3.5} />
        )}
        {isError && <TriangleAlert className="size-4 text-destructive" />}
      </span>

      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "truncate text-sm leading-5 font-normal",
            isRunning
              ? "text-foreground"
              : isError
                ? "text-destructive"
                : "text-foreground/90",
          )}
        >
          {title}
          <span className="sr-only"> ({stateLabel})</span>
        </p>
        {step.description && (
          <p className="truncate text-xs leading-4 text-muted-foreground">
            {step.description}
          </p>
        )}
      </div>
    </li>
  );
}

/**
 * One labelled fact.
 *
 * The icon carries the meaning visually — "27 Nov – 01 Dec" says nothing on
 * its own — so the label is kept for screen readers rather than dropped.
 */
function DetailRow({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof House;
  label: string;
  value: string;
}) {
  return (
    <p className="flex items-center gap-2.5 text-sm">
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="sr-only">{label}:</span>
      <span className="min-w-0 truncate">{value}</span>
    </p>
  );
}

/**
 * One approved action, in whichever state it has reached.
 *
 * Running work pulses so it reads as live at a glance; settled work stops
 * moving and leads with what came back, which is the only part an operator
 * still needs once the agent has done its job.
 */
function ActionRow({
  action,
  onComplete,
  onTakeOver,
  onCancel,
}: {
  action: ActiveAction;
  onComplete: (actionId: string, update: string) => void;
  onTakeOver: (actionId: string) => void;
  onCancel: (actionId: string, reason: string) => void;
}) {
  const [outcome, setOutcome] = React.useState("");
  const isRunning = action.status === "in_progress";
  const failed = action.status === "failed";
  const cancelled = action.status === "cancelled";
  const heading = isRunning
    ? action.label
    : (action.outcomeLabel ?? action.label);

  return (
    // Each action sits on the same light grey as a selected row in the list,
    // so a panel with three of them reads as three things rather than one
    // paragraph.
    <div className="flex items-start gap-2.5 rounded-md bg-muted p-3">
      <span
        aria-hidden
        className="mt-0.5 flex size-4 shrink-0 items-center justify-center"
      >
        {isRunning && (
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-unread opacity-75" />
            <span className="relative inline-flex size-2 rounded-full bg-unread" />
          </span>
        )}
        {action.status === "done" && (
          <span className="flex size-4 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check className="size-2.5" strokeWidth={3} />
          </span>
        )}
        {failed && <TriangleAlert className="size-4 text-destructive" />}
        {cancelled && (
          <span className="flex size-4 items-center justify-center rounded-full bg-muted-foreground/20 text-muted-foreground">
            <X className="size-2.5" strokeWidth={3} />
          </span>
        )}
      </span>

      <div className="min-w-0 flex-1">
        <p
          className={cn(
            "text-sm font-medium",
            failed && "text-destructive",
            cancelled && "text-muted-foreground line-through",
          )}
        >
          {heading}
        </p>
        {action.detail && (
          <p className="truncate text-sm text-muted-foreground">
            {action.detail}
          </p>
        )}
        {action.contact && isRunning && (
          <a
            href={`${action.channel === "email" ? "mailto" : "tel"}:${action.contact}`}
            className="text-sm font-medium text-unread underline-offset-2 hover:underline"
          >
            {action.contact}
          </a>
        )}
        {action.update && (
          <p className="mt-1.5 rounded-md bg-background px-2 py-1.5 text-sm">
            {action.update}
          </p>
        )}
        <p className="mt-1 text-xs text-timestamp">
          {isRunning
            ? `Started ${timeOf(action.startedAt)}`
            : `${failed ? "Failed" : cancelled ? "Cancelled" : "Finished"} ${timeOf(action.completedAt ?? action.startedAt)}`}
        </p>

        {/* Whoever did the work says how it went, so the agent's own jobs do
            not ask the operator to type a reply they never read. But waiting
            cannot be the only ending available: an email nobody answers would
            pulse here forever. Taking it over makes it a person's job, and it
            moves itself up into "Needs you". */}
        {isRunning && action.executor === "agent" && (
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Waiting for a reply to read.
            </p>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 shrink-0 text-xs text-muted-foreground"
                onClick={() => onCancel(action.id, "Cancelled by operator")}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 shrink-0 text-xs"
                onClick={() => onTakeOver(action.id)}
              >
                Take over
              </Button>
            </div>
          </div>
        )}

        {isRunning && action.executor === "human" && (
          <form
            className="mt-2 flex items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              const text = outcome.trim();
              if (!text) return;
              onComplete(action.id, text);
              setOutcome("");
            }}
          >
            <Input
              value={outcome}
              onChange={(event) => setOutcome(event.target.value)}
              placeholder="What did they say?"
              aria-label={`Outcome of: ${action.label}`}
              className="h-7 bg-background text-xs"
            />
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={outcome.trim().length === 0}
            >
              Done
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => {
                const reason = outcome.trim() || "Cancelled by operator";
                onCancel(action.id, reason);
                setOutcome("");
              }}
            >
              Cancel
            </Button>
          </form>
        )}
      </div>
      <span className="sr-only">
        {isRunning
          ? "In progress"
          : failed
            ? "Failed"
            : cancelled
              ? "Cancelled"
              : "Done"}
      </span>
    </div>
  );
}
