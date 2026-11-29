"use client";

import { ActorTag } from "@/components/dashboard/actor-tag";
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
import type { CloseSuggestion } from "@/lib/domain/types";

interface CloseCardProps {
  suggestion: CloseSuggestion;
  /** Close the case and hand the guest back to the agent. */
  onClose: () => void;
  /** Not finished, but the agent can take it from here. */
  onHandBack: () => void;
  /** Not finished, and it stays with the operator. */
  onDismiss: () => void;
}

/**
 * The other gate.
 *
 * The approval card is the agent asking to do something. This is the agent
 * asking to stop — it has read the thread, it thinks the guest is satisfied,
 * and in manual mode it may not act on that. Same card, same place above the
 * composer, because to an operator both are the same kind of interruption: a
 * question with the evidence attached.
 */
export function CloseCard({
  suggestion,
  onClose,
  onHandBack,
  onDismiss,
}: CloseCardProps) {
  const returning = suggestion.kind === "returning";
  return (
    <Card
      className={cn(
        "gap-4 rounded-md bg-card ring-0 [--card-spacing:--spacing(4.5)]",
        // Opaque, like the approval card: the thread scrolls behind it.
        "border border-border",
      )}
    >
      <CardHeader className="gap-1">
        <ActorTag actor="human" className="mb-1">
          Needs your decision
        </ActorTag>
        <CardTitle className="text-base leading-6 font-medium">
          {returning
            ? "The guest is back — is the earlier case finished?"
            : "Is this conversation done?"}
        </CardTitle>
        <CardDescription className="text-sm text-foreground">
          {suggestion.reason || "The agent thinks this one is finished."}
        </CardDescription>
      </CardHeader>

      <CardContent>
        {/* Says why they are being asked at all, and what the first button
            does beyond closing — it also gives the guest back to the agent,
            which is not something to discover afterwards. */}
        <p className="text-sm text-muted-foreground">
          {returning
            ? "Close it if nothing more is needed. Keep it open if this is still the same case, or a new one to work on. The agent answers the guest either way."
            : "You are answering this conversation, so the agent cannot close it. Closing moves the ticket to Closed and puts the agent back on it."}
        </p>
      </CardContent>

      <CardFooter className="justify-end gap-2 pb-(--card-spacing)">
        <Button variant={returning ? "outline" : "ghost"} onClick={onDismiss}>
          {returning ? "Keep open" : "Not yet"}
        </Button>
        {!returning && (
          <Button variant="outline" onClick={onHandBack}>
            Hand back to agent
          </Button>
        )}
        <Button onClick={onClose}>Close ticket</Button>
      </CardFooter>
    </Card>
  );
}
