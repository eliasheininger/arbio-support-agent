"use client";

import { Phone, TriangleAlert } from "lucide-react";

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
import type { Conversation, Handover } from "@/lib/domain/types";

interface HandoverCardProps {
  handover: Handover;
  /** For the "Call them" action — the agent only asks for a call sometimes. */
  conversation: Conversation;
  /** "I've got it": the card goes, the conversation stays with the operator. */
  onAcknowledge: () => void;
  /** False alarm: give the guest back to the agent. */
  onHandBack: () => void;
}

/**
 * The agent stepping back.
 *
 * Not a question, unlike the approval and close cards. By the time this is
 * on screen the conversation is already manual — `escalate_to_human` takes
 * it off the agent as it records, because the agent has just told the guest
 * a colleague is taking over and a promise that waits for a click is not a
 * promise. So the buttons are "I know" and "actually, no", not "allow".
 */
export function HandoverCard({
  handover,
  conversation,
  onAcknowledge,
  onHandBack,
}: HandoverCardProps) {
  const urgent = handover.urgency === "urgent";
  // Only the phone number the store already has. The agent asking for a call
  // and the operator then hunting for the number is the gap this closes.
  const number = conversation.waId;

  return (
    <Card
      className={cn(
        "gap-4 rounded-md bg-card ring-0 [--card-spacing:--spacing(4.5)]",
        // Same frame as the approval and close cards. The urgency is
        // carried by the icon and the wording, not by the border — a card
        // that reshapes itself reads as a different component.
        "border border-border",
      )}
    >
      <CardHeader className="gap-1">
        <CardTitle className="flex items-center gap-2 text-base leading-6 font-medium">
          <TriangleAlert
            className={cn(
              "size-4 shrink-0",
              urgent ? "text-attention" : "text-muted-foreground",
            )}
          />
          {urgent
            ? "Urgent — the agent has handed this to you"
            : "The agent has handed this over"}
        </CardTitle>
        <CardDescription className="text-sm text-foreground">
          {handover.reason || "The agent judged this needs a person."}
        </CardDescription>
      </CardHeader>

      <CardContent>
        <p className="text-sm text-muted-foreground">
          {conversation.title} is yours now — the agent has stopped replying
          and will not answer again until you hand it back.
          {handover.channel === "phone" &&
            " It asked for a call rather than a message, so the guest is not waiting on text."}
        </p>
      </CardContent>

      <CardFooter className="justify-end gap-2 pb-(--card-spacing)">
        <Button variant="ghost" onClick={onHandBack}>
          Hand back to agent
        </Button>
        {handover.channel === "phone" && number && (
          <Button
            variant="outline"
            onClick={() => window.open(`tel:+${number}`, "_self")}
          >
            <Phone />
            Call them
          </Button>
        )}
        <Button onClick={onAcknowledge}>I&rsquo;ve got it</Button>
      </CardFooter>
    </Card>
  );
}
