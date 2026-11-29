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
  Send,
  TriangleAlert,
  UserRound,
  Users,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cn } from "cn";

import { ActorDot, type ActorState } from "@/components/dashboard/actor-tag";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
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
import { milestonesFromTraces } from "@/lib/domain/milestones";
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
  const { details, steps, phases, activeActions } = conversation;

  const tasks = orderTasks(activeActions);
  const stages =
    phases.length > 0
      ? phases
      : milestonesFromTraces(steps, {
          closed: conversation.status === "closed",
        });

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-4 py-5 pr-6 pl-3">
        {/* One card per task, no wrapper around them. The first card is
            always the thing an operator should do next, so the panel answers
            "is there anything here for me?" from its top edge. */}
        {tasks.map((action) => (
          <TaskCard
            key={action.id}
            action={action}
            onComplete={onCompleteAction}
            onTakeOver={onTakeOverAction}
            onCancel={onCancelAction}
          />
        ))}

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
            {/* Neutral on purpose: this is where the case stands, not whose
                move it is, so it carries neither actor colour. */}
            <CardTitle className="truncate text-sm leading-6 font-medium text-label">
              Progress
            </CardTitle>
          </CardHeader>
          <CardContent>
            {/* Main points first, always. The agent's own stages when it
                named them; otherwise stages read off what its calls did —
                a raw list of every lookup told an operator nothing about
                where the case stood. Either way the calls fold underneath. */}
            {stages.length > 0 ? (
              <ol className="flex flex-col gap-2">
                {stages.map((phase) => (
                  <PhaseRow key={phase.id} phase={phase} />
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
        !done &&
          working &&
          "border-[1.5px] border-dashed border-foreground/70 motion-safe:animate-[spin_2.5s_linear_infinite]",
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
          failed ? "text-destructive" : "text-muted-foreground",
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
 * The order the cards are drawn in: what a person has to do, then what the
 * agent is doing, then everything already settled. Within each group the
 * order is the order the work started.
 */
function orderTasks(actions: ActiveAction[]): ActiveAction[] {
  const rank = (action: ActiveAction) =>
    action.status !== "in_progress" ? 2 : action.executor === "human" ? 0 : 1;
  return actions
    .map((action, index) => ({ action, index }))
    .sort((a, b) => rank(a.action) - rank(b.action) || a.index - b.index)
    .map(({ action }) => action);
}

/**
 * Who the task involves, as a name and a second line.
 *
 * Actions now carry the party whole. Ones recorded before that only have
 * `detail`, which was always built as "name · detail", so splitting it on
 * the first separator gives the same two lines back.
 */
function partyOf(action: ActiveAction): ActiveAction["party"] {
  if (action.party) return action.party;
  if (!action.detail) return undefined;
  const [name, ...rest] = action.detail.split(" · ");
  return { name, detail: rest.join(" · ") || undefined };
}

/** What the outcome box is asking for, in the channel's own words. */
function outcomeLabel(channel: ActiveAction["channel"]): string {
  if (channel === "phone") return "What they said";
  if (channel === "email") return "Their reply";
  return "How it went";
}

/**
 * One task, on its own card.
 *
 * The heading is the task itself — "Call the plumber" — rather than a
 * category, because the question an operator brings to this pane is "what
 * do I have to do?", and a card titled "Human task" makes them read a second
 * line to find out. Whose it is lives in the dot: orange for a person, blue
 * for the agent. The words stay black.
 *
 * Below that, in the order the work happens: who to reach, how to reach
 * them, and where to write down what they said.
 */
function TaskCard({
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
  const outcomeId = React.useId();
  const isRunning = action.status === "in_progress";
  const failed = action.status === "failed";
  const cancelled = action.status === "cancelled";
  const human = action.executor === "human";
  const yours = human && isRunning;
  const raw = isRunning ? action.label : (action.outcomeLabel ?? action.label);
  // Some labels open with the subject, which the agent lowercases to fit
  // mid-sentence ("late checkout arranged"). As a heading it starts a line.
  const heading = raw.charAt(0).toUpperCase() + raw.slice(1);
  const state: ActorState = isRunning
    ? "running"
    : failed
      ? "failed"
      : "done";
  const party = partyOf(action);
  const ContactIcon = action.channel === "email" ? Mail : Phone;
  const canSend = outcome.trim().length > 0;

  function send() {
    const text = outcome.trim();
    if (!text) return;
    onComplete(action.id, text);
    setOutcome("");
  }

  return (
    <Card className={cn(PANEL, "gap-4")}>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ActorDot actor={action.executor} state={state} />
          <CardTitle
            className={cn(
              "min-w-0 flex-1 text-sm leading-6 font-medium",
              failed
                ? "text-destructive"
                : cancelled
                  ? "text-muted-foreground line-through"
                  : isRunning
                    ? "text-foreground"
                    : "text-foreground/80",
            )}
          >
            {heading}
            <span className="sr-only">
              {yours
                ? " — yours to do"
                : isRunning
                  ? " — the agent is doing this"
                  : failed
                    ? " — failed"
                    : cancelled
                      ? " — cancelled"
                      : " — done"}
            </span>
          </CardTitle>
          {/* How long an open task has been waiting is worth a glance; a
              finished one only needs when. */}
          <span className="shrink-0 text-xs text-timestamp tabular-nums">
            {isRunning
              ? `since ${timeOf(action.startedAt)}`
              : timeOf(action.completedAt ?? action.startedAt)}
          </span>
        </div>
      </CardHeader>

      <CardContent className="flex flex-col gap-3">
        {party && (
          <div className="flex items-center gap-3">
            <Avatar className="size-9">
              <AvatarFallback className="bg-[#eeeeee] text-xs text-muted-foreground">
                {party.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="truncate text-sm leading-5 font-medium">
                {party.name}
              </p>
              {party.detail && (
                <p className="truncate text-sm leading-5 text-[#959595]">
                  {party.detail}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Only on the operator's own tasks: it is the thing to press. On
            the agent's it would be an invitation to ring a vendor the agent
            is already writing to. */}
        {yours && action.contact && (
          <a
            href={`${action.channel === "email" ? "mailto" : "tel"}:${action.contact}`}
            className="inline-flex w-fit max-w-full items-center gap-2.5 rounded-lg bg-muted px-3 py-2 text-sm font-medium text-foreground transition-colors hover:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_6%)] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ContactIcon aria-hidden className="size-4 shrink-0" />
            <span className="truncate tabular-nums">{action.contact}</span>
          </a>
        )}

        {/* What came back. The part worth reading once the work is done. */}
        {action.update && (
          <p className="rounded-lg bg-muted px-3 py-2 text-sm">
            {action.update}
          </p>
        )}

        {yours && (
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            {/* Says what happens to the words before anyone types them.
                The outcome is relayed to the guest verbatim — see
                api/actions — so "arriving at 16:00" is a promise, and an
                operator should know that while writing it, not after. */}
            <label htmlFor={outcomeId} className="text-xs text-timestamp">
              {outcomeLabel(action.channel)} · sent to the guest as written
            </label>
            <InputGroup
              // Same treatment as the composer: grey fill, no border, and
              // opted out of the dimming InputGroup applies when it holds a
              // disabled control — here the send button, before anything is
              // typed.
              className="rounded-lg border-0 bg-muted has-disabled:bg-muted has-disabled:opacity-100 dark:bg-muted dark:has-disabled:bg-muted"
            >
              <InputGroupTextarea
                id={outcomeId}
                value={outcome}
                onChange={(event) => setOutcome(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    send();
                  }
                }}
                placeholder="e.g. Arriving around 16:00"
                className="min-h-12 px-3 pt-2.5 text-sm"
              />
              <InputGroupAddon align="block-end" className="pt-0">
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
                <InputGroupButton
                  type="submit"
                  size="icon-sm"
                  aria-label="Send to the guest and finish the task"
                  disabled={!canSend}
                  className="ml-auto rounded-full bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40"
                >
                  <Send className="size-3.5" />
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </form>
        )}

        {/* The agent's own job asks nothing of the operator — except that
            waiting cannot be the only ending: an email nobody answers would
            sit here forever. Taking it over makes it a person's job, and
            the card turns orange and grows the outcome box. */}
        {isRunning && !human && (
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted-foreground">
              Waiting for their reply.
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
      </CardContent>
    </Card>
  );
}
