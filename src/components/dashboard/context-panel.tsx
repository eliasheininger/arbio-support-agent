import { CalendarDays, Check, House, UserRound } from "lucide-react";
import { cn } from "cn";

import {
  Stepper,
  StepperIndicator,
  StepperItem,
  StepperNav,
  StepperSeparator,
  StepperTitle,
} from "@/components/reui/stepper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Conversation } from "@/lib/domain/types";
import { timeOf } from "@/lib/time";

const PANEL =
  "rounded-md border border-border bg-card ring-0 gap-3 [--card-spacing:--spacing(4.5)]";

/**
 * The right pane: what the operator needs to judge the conversation without
 * opening another system — which flat, which guest, and how far the ticket
 * has got.
 */
export function ContextPanel({ conversation }: { conversation: Conversation }) {
  const { details, resolution, activeActions } = conversation;

  // The step in progress is the first one not yet done; once every step is
  // done the active marker sits past the end so nothing is highlighted.
  const firstPending = resolution.findIndex((step) => !step.done);
  const activeStep =
    firstPending === -1 ? resolution.length + 1 : firstPending + 1;

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-4 py-5 pr-6 pl-3">
        {activeActions.length > 0 && (
          <Card className={cn(PANEL)}>
            <CardHeader>
              <CardTitle className="text-sm leading-6 font-medium text-label">
                Ongoing Action
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {activeActions.map((action) => (
                <div key={action.id} className="flex items-start gap-2.5">
                  <span
                    aria-hidden
                    className="relative mt-1.5 flex size-2 shrink-0"
                  >
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-unread opacity-75" />
                    <span className="relative inline-flex size-2 rounded-full bg-unread" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{action.label}</p>
                    {action.detail && (
                      <p className="truncate text-sm text-muted-foreground">
                        {action.detail}
                      </p>
                    )}
                    <p className="mt-0.5 text-xs text-timestamp">
                      Started {timeOf(action.startedAt)}
                    </p>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        <Card className={cn(PANEL)}>
          <CardHeader>
            <CardTitle className="text-sm leading-6 font-medium text-label">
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
            <CardTitle className="text-sm leading-6 font-medium text-label">
              Resolution Progress
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Stepper
              value={activeStep}
              orientation="vertical"
              indicators={{ completed: <Check className="size-3.5" /> }}
            >
              <StepperNav>
                {resolution.map((step, index) => {
                  const isLast = index === resolution.length - 1;
                  const state = step.done
                    ? "done"
                    : index + 1 === activeStep
                      ? "in progress"
                      : "not started";

                  return (
                    <StepperItem
                      key={step.id}
                      step={index + 1}
                      completed={step.done}
                      className="relative items-start not-last:flex-1"
                    >
                      {/* Read-only: no StepperTrigger, so the ticket drives
                          the state rather than a click. */}
                      <div className="flex items-start gap-2.5 pb-5 last:pb-0">
                        <StepperIndicator className="size-5 text-[10px]">
                          {index + 1}
                        </StepperIndicator>
                        <StepperTitle className="mt-0.5 text-left text-sm">
                          {step.label}
                          <span className="sr-only"> ({state})</span>
                        </StepperTitle>
                      </div>
                      {!isLast && (
                        <StepperSeparator className="absolute inset-y-0 top-6 left-2.5 -order-1 m-0 -translate-x-1/2 bg-border group-data-[state=completed]/step:bg-primary group-data-[orientation=vertical]/stepper-nav:h-[calc(100%-1.75rem)]" />
                      )}
                    </StepperItem>
                  );
                })}
              </StepperNav>
            </Stepper>
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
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
