"use client";

import { ActorTag } from "@/components/dashboard/actor-tag";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "cn";
import type { ApprovalRequest } from "@/lib/domain/types";

interface ApprovalCardProps {
  approval: ApprovalRequest;
  onApprove: (id: string) => void;
  onDecline: (id: string) => void;
}

/**
 * The gate.
 *
 * The agent proposes a consequential action and stops. This card is what an
 * operator reads before letting it through: the action, the agent's reasoning,
 * who it would dispatch, and what it costs.
 */
export function ApprovalCard({
  approval,
  onApprove,
  onDecline,
}: ApprovalCardProps) {
  return (
    <Card
      className={cn(
        "gap-4 rounded-md bg-card ring-0 [--card-spacing:--spacing(4.5)]",
        // Pinned above the composer with the thread scrolling behind it, so
        // it stays opaque — no shadow, the border carries the separation.
        "border border-border",
      )}
    >
      <CardHeader className="gap-1">
        {/* The gate is the clearest "your move" on the screen, so it wears
            the same orange eyebrow as a human task in the side panel. */}
        <ActorTag actor="human" state="running" className="mb-1">
          {approval.urgent ? "Urgent — needs your approval" : "Needs your approval"}
        </ActorTag>
        <CardTitle className="text-base leading-6 font-medium">
          {approval.title}
        </CardTitle>
        <CardDescription className="text-sm text-foreground">
          {approval.rationale}
        </CardDescription>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        {/* Only some actions have a counterparty. A refund has none, and an
            empty avatar row would read as missing data rather than absence. */}
        {approval.party && (
          <div className="flex items-center gap-3">
            <Avatar className="size-9">
              <AvatarFallback className="bg-[#eeeeee] text-xs text-muted-foreground">
                {approval.party.name.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="truncate text-sm leading-6 font-medium">
                {approval.party.name}
              </p>
              {approval.party.detail && (
                <p className="text-sm text-[#959595]">
                  {approval.party.detail}
                </p>
              )}
            </div>
          </div>
        )}

        <dl className="overflow-hidden rounded-md border border-border">
          {approval.facts.map((fact, index) => (
            <div
              key={fact.label}
              className={cn(
                "flex h-14 items-center justify-between px-4",
                index < approval.facts.length - 1 && "border-b border-muted",
              )}
            >
              <dt className="text-sm font-medium">{fact.label}</dt>
              <dd className="text-sm">{fact.value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>

      <CardFooter className="justify-end gap-2 pb-(--card-spacing)">
        <Button variant="outline" onClick={() => onDecline(approval.id)}>
          Decline
        </Button>
        <Button onClick={() => onApprove(approval.id)}>Approve Action</Button>
      </CardFooter>
    </Card>
  );
}
