import { cn } from "cn";

import { ScrollArea } from "@/components/ui/scroll-area";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { Conversation } from "@/lib/domain/types";

const PANEL =
  "rounded-md border border-border bg-card ring-0 gap-3 [--card-spacing:--spacing(4.5)]";

/**
 * The right pane: what the operator needs to judge the conversation without
 * opening another system — which flat, which guest, and how far the ticket
 * has got.
 */
export function ContextPanel({ conversation }: { conversation: Conversation }) {
  const { details, resolution } = conversation;

  return (
    <ScrollArea className="h-full">
      <div className="flex flex-col gap-4 py-5 pr-6 pl-3">
        <Card className={cn(PANEL)}>
          <CardHeader>
            <CardTitle className="text-sm leading-6 font-medium text-label">
              Details
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm">{details.property}</p>
            <p className="text-sm">{details.tenantName}</p>
            <p className="text-sm">{details.checkInOut}</p>
          </CardContent>
        </Card>

        <Card className={cn(PANEL)}>
          <CardHeader>
            <CardTitle className="text-sm leading-6 font-medium text-label">
              Resolution Progress
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-[11px]">
              {resolution.map((step) => (
                <li key={step.id} className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      "size-[15px] shrink-0 rounded-full border",
                      step.done
                        ? "border-primary bg-primary"
                        : "border-border bg-transparent",
                    )}
                  />
                  <span className="text-sm">{step.label}</span>
                  <span className="sr-only">
                    {step.done ? "(done)" : "(not started)"}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </ScrollArea>
  );
}
