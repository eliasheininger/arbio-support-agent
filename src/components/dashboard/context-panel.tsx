"use client";

import * as React from "react";
import {
  Archive,
  ArrowLeftRight,
  BookOpen,
  Building2,
  CalendarClock,
  CalendarDays,
  CalendarSearch,
  Check,
  ChevronRight,
  ClipboardList,
  Coins,
  Globe,
  House,
  KeyRound,
  LoaderCircle,
  Mail,
  Phone,
  Route,
  Search,
  TriangleAlert,
  UserRound,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";

import {
  ActorDot,
  ActorTag,
  type ActorState,
} from "@/components/dashboard/actor-tag";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { PROGRESS_TOOL } from "@/lib/agent/tools/types";
import type {
  ActiveAction,
  AgentStep,
  CasePhase,
  Conversation,
} from "@/lib/domain/types";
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
}: {
  conversation: Conversation;
  onCompleteAction: (actionId: string, update: string) => void;
  onTakeOverAction: (actionId: string) => void;
}) {
  const { details, steps, phases, activeActions } = conversation;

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
            progress bar and nobody picks up the phone. The orange frame is
            the loudest thing in this pane for exactly that reason. */}
        {yourTasks.length > 0 && (
          <Card className={cn(PANEL, "border-human/40")}>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5 text-sm leading-6 font-medium text-label">
                <ActorDot actor="human" />
                <span className="truncate">Needs you</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {yourTasks.map((action) => (
                <ActionRow
                  key={action.id}
                  action={action}
                  onComplete={onCompleteAction}
                  onTakeOver={onTakeOverAction}
                />
              ))}
            </CardContent>
          </Card>
        )}

        {/* Mixed by nature — the agent's open work and everything either of
            them has already finished — so the card takes no colour and each
            row says whose it was. */}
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
            {/* Stages and traces are the agent narrating itself, so the blue
                sits once on the heading rather than being repeated down
                every row. */}
            <CardTitle className="flex items-center gap-1.5 text-sm leading-6 font-medium text-label">
              <ActorDot actor="agent" />
              <span className="truncate">Progress</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            {/* Stages when the agent has named them. A case where it never
                did — or one from before stages existed — shows its traces
                on their own, so its history does not vanish. */}
            {phases.length > 0 ? (
              <ol className="flex flex-col gap-2">
                {phases.map((phase) => (
                  <PhaseRow key={phase.id} phase={phase} />
                ))}
              </ol>
            ) : steps.length > 0 ? (
              <ol className="flex flex-col gap-2">
                {steps.map((step, index) => (
                  <TraceRow key={step.id} step={step} index={index} />
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">No progress yet.</p>
            )}
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  );
}

/**
 * One stage of the case: a dashed ring while it is still being worked, a
 * filled check once the case has moved past it.
 *
 * Its tool calls fold underneath, opened from the row itself — the count and
 * chevron sit at the end of the stage's own line, so the list stays one row
 * per stage. Folded because the stage is what an operator scans for, "where
 * is this case?", and the calls are the evidence, wanted when the answer
 * looks wrong.
 *
 * Motion is there to say what changed, and only that: a new stage fades in,
 * the check pops when the case moves past a stage, the dashed ring turns
 * while one of the stage's calls is running, the fold slides open and its
 * traces follow one after another. All of it stands still under
 * prefers-reduced-motion.
 */
function PhaseRow({ phase }: { phase: CasePhase }) {
  const done = phase.status === "done";
  const count = phase.steps.length;
  const failed = phase.steps.some((step) => step.status === "error");
  const working = phase.steps.some((step) => step.status === "running");

  const marker = (
    <span
      aria-hidden
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded-full transition-colors duration-300",
        done && "bg-primary text-primary-foreground",
        !done &&
          !working &&
          "border-[1.5px] border-dashed border-muted-foreground/55",
        // Blue while it turns: this is the agent working, and it is the
        // only moving thing in the card that could be mistaken for a job
        // somebody has to pick up.
        !done &&
          working &&
          "border-[1.5px] border-dashed border-agent motion-safe:animate-[spin_2.5s_linear_infinite]",
      )}
    >
      {done && (
        <Check
          className="size-2.5 motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-50 motion-safe:duration-300"
          strokeWidth={3.5}
        />
      )}
    </span>
  );

  // A stage that has just been named slides in from the left, so the eye
  // goes to it; on first paint every row does, once, which reads as the
  // list arriving rather than as noise.
  const arrive =
    "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-left-1 motion-safe:duration-300";

  const title = (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-sm leading-5",
        done ? "text-foreground/90" : "font-medium text-foreground",
      )}
    >
      {phase.title}
      <span className="sr-only">{done ? " (done)" : " (in progress)"}</span>
    </span>
  );

  if (count === 0) {
    return (
      <li className={cn("flex items-center gap-2.5 py-0.5", arrive)}>
        {marker}
        {title}
      </li>
    );
  }

  return (
    <li className={arrive}>
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-center gap-2.5 rounded-sm py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
          {marker}
          {title}
          <span className="flex shrink-0 items-center gap-1 text-xs leading-4 text-muted-foreground transition-colors group-hover:text-foreground">
            {failed && (
              <TriangleAlert aria-hidden className="size-3 text-destructive" />
            )}
            {count}
            <span className="sr-only">
              {count === 1 ? " step" : " steps"}
              {failed ? ", one or more failed" : ""}
            </span>
            <ChevronRight
              aria-hidden
              className="size-3.5 transition-transform duration-200 ease-out group-data-[panel-open]:rotate-90 motion-reduce:transition-none"
            />
          </span>
        </CollapsibleTrigger>

        <CollapsibleContent>
          {/* Spacing inside the panel, not a margin on it, so the height
              animation starts from a true zero. The rule runs down from the
              middle of the marker, and the traces start where the stage
              title does. */}
          <div className="pt-1.5">
            <ol className="ml-[7px] flex flex-col gap-2 border-l border-border py-1 pl-[18px]">
              {phase.steps.map((step, index) => (
                <TraceRow key={step.id} step={step} index={index} />
              ))}
            </ol>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** What kind of call a trace is, at a glance. */
const TRACE_ICONS: Record<string, LucideIcon> = {
  find_booking: CalendarSearch,
  get_apartment: House,
  get_building: Building2,
  load_playbook: BookOpen,
  search_knowledge: Search,
  search_web: Globe,
  search_ops_emails: Mail,
  get_scheduled_work: ClipboardList,
  get_lock_status: KeyRound,
  find_team_or_vendor: Users,
  check_availability: CalendarDays,
  raise_job: ClipboardList,
  escalate_to_human: UserRound,
  close_case: Archive,
  [PROGRESS_TOOL]: Route,
  dispatch_vendor: Wrench,
  offer_compensation: Coins,
  request_access_code: KeyRound,
  offer_move: ArrowLeftRight,
  change_booking: CalendarClock,
  contact_owner: Phone,
};

/**
 * One tool call, as a trace: an icon for the kind of call and what it did,
 * on one line.
 *
 * No check marks. Those belong to stages, and a column of them made every
 * lookup read like a milestone. No second line either: what came back is in
 * the tooltip, and read out to screen readers, so the list stays airy. A call
 * that is still running turns its icon into a spinner; one that failed shows
 * the warning in red.
 */
function TraceRow({ step, index = 0 }: { step: AgentStep; index?: number }) {
  const running = step.status === "running";
  const failed = step.status === "error";
  const Icon = failed
    ? TriangleAlert
    : running
      ? LoaderCircle
      : (TRACE_ICONS[step.tool] ?? Route);

  return (
    <li
      title={step.description}
      // Each trace follows the one above it, so opening a stage reads as the
      // calls playing back in order. Capped, so a long stage is not slow.
      style={{ animationDelay: `${Math.min(index, 8) * 35}ms` }}
      className="flex items-center gap-2 text-sm leading-5 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:fill-mode-both motion-safe:duration-300"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          failed
            ? "text-destructive"
            : running
              ? "text-agent"
              : "text-muted-foreground",
          running && "motion-safe:animate-spin",
        )}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          failed ? "text-destructive" : "text-foreground/80",
        )}
      >
        {running ? step.runningTitle : step.doneTitle}
        <span className="sr-only">
          {running ? " (running)" : failed ? " (failed)" : ""}
          {step.description ? `: ${step.description}` : ""}
        </span>
      </span>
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
 * Opens with whose job it is, because that is the question an operator is
 * actually asking when they glance at this pane — "is there anything here
 * for me?" — and it is answered by a colour before any of the words are
 * read. Running work pulses so it reads as live; settled work stops moving
 * and leads with what came back.
 */
function ActionRow({
  action,
  onComplete,
  onTakeOver,
}: {
  action: ActiveAction;
  onComplete: (actionId: string, update: string) => void;
  onTakeOver: (actionId: string) => void;
}) {
  const [outcome, setOutcome] = React.useState("");
  const isRunning = action.status === "in_progress";
  const failed = action.status === "failed";
  const heading = isRunning
    ? action.label
    : (action.outcomeLabel ?? action.label);
  const state: ActorState = isRunning
    ? "running"
    : failed
      ? "failed"
      : "done";
  const human = action.executor === "human";
  const ContactIcon = action.channel === "email" ? Mail : Phone;

  return (
    // Each action sits on the same light grey as a selected row in the list,
    // so a panel with three of them reads as three things rather than one
    // paragraph.
    <div className="flex flex-col gap-1.5 rounded-md bg-muted p-3">
      <ActorTag actor={action.executor} state={state}>
        {human ? "Human task" : "Agent task"}
      </ActorTag>

      <div className="min-w-0">
        <p className={cn("text-sm font-medium", failed && "text-destructive")}>
          {heading}
        </p>
        {action.detail && (
          <p className="truncate text-sm text-muted-foreground">
            {action.detail}
          </p>
        )}
        {action.contact && isRunning && (
          // On a human task this is the thing to go and do, so it is tinted
          // like the rest of the row rather than being a generic link.
          <a
            href={`${action.channel === "email" ? "mailto" : "tel"}:${action.contact}`}
            className={cn(
              "mt-1 inline-flex w-fit max-w-full items-center gap-1.5 rounded-md bg-background px-2 py-1 text-sm font-medium underline-offset-2 hover:underline",
              human ? "text-human-foreground" : "text-agent-foreground",
            )}
          >
            <ContactIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{action.contact}</span>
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
            : `${failed ? "Failed" : "Finished"} ${timeOf(action.completedAt ?? action.startedAt)}`}
        </p>

        {/* Whoever did the work says how it went, so the agent's own jobs do
            not ask the operator to type a reply they never read. But waiting
            cannot be the only ending available: an email nobody answers would
            pulse here forever. Taking it over makes it a person's job, and it
            moves itself up into "Needs you". */}
        {isRunning && !human && (
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Waiting for a reply to read.
            </p>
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
        )}

        {isRunning && human && (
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
          </form>
        )}
      </div>
      <span className="sr-only">
        {isRunning ? "In progress" : failed ? "Failed" : "Done"}
      </span>
    </div>
  );
}
