"use client";

import { Bot, Check, UserRound } from "lucide-react";
import { useState } from "react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { ActionExecutor, ConversationMode } from "@/lib/domain/types";

/**
 * The chip in the composer, and the icons in the dialog behind it.
 *
 * This control is the one place an operator declares who is answering, so it
 * says so in the product's own two colours rather than in grey: blue while
 * the agent has the conversation, orange the moment a person takes it. See
 * the token block in globals.css.
 */
const TRIGGER_TONE: Record<ActionExecutor, string> = {
  agent:
    "bg-agent-surface text-agent-foreground hover:bg-[color-mix(in_oklch,var(--agent-surface),var(--agent)_14%)]",
  human:
    "bg-human-surface text-human-foreground hover:bg-[color-mix(in_oklch,var(--human-surface),var(--human)_14%)]",
};

const ICON_TONE: Record<ActionExecutor, string> = {
  agent: "text-agent",
  human: "text-human",
};

const MODES: {
  value: ConversationMode;
  label: string;
  description: string;
  icon: typeof Bot;
  /** Whose conversation this mode makes it. Drives the colour, everywhere. */
  actor: ActionExecutor;
}[] = [
  {
    value: "auto",
    label: "Agent Mode",
    description:
      "The agent answers the guest on its own. Anything that costs money or sends someone out still waits for your approval.",
    icon: Bot,
    actor: "agent",
  },
  {
    value: "manual",
    label: "Manual Mode",
    description:
      "The agent stops replying and you take the conversation. It keeps reading along, so you can hand back at any point.",
    icon: UserRound,
    actor: "human",
  },
];

interface ModeDialogProps {
  mode: ConversationMode;
  onModeChange: (mode: ConversationMode) => void;
}

/**
 * Lets an employee take a conversation off the agent and answer it
 * themselves — the handover described in docs/human-in-the-loop.md.
 */
export function ModeDialog({ mode, onModeChange }: ModeDialogProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ConversationMode>(mode);

  function handleOpenChange(next: boolean) {
    // Start each visit from the mode actually in force, so closing without
    // saving never leaves a stale selection behind.
    if (next) setDraft(mode);
    setOpen(next);
  }

  const current = MODES.find((m) => m.value === mode) ?? MODES[0];
  const CurrentIcon = current.icon;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          <button
            type="button"
            className={cn(
              "flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium transition-colors",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              TRIGGER_TONE[current.actor],
            )}
          />
        }
      >
        <CurrentIcon className="size-4 shrink-0" />
        {current.label}
      </DialogTrigger>

      <DialogContent>
        <DialogHeader>
          <DialogTitle>Who answers this conversation?</DialogTitle>
          <DialogDescription>
            Switch between letting the agent reply and answering the guest
            yourself. This applies to this conversation only.
          </DialogDescription>
        </DialogHeader>

        <div
          role="radiogroup"
          aria-label="Conversation mode"
          className="flex flex-col gap-2"
        >
          {MODES.map((option) => {
            const isSelected = option.value === draft;
            const Icon = option.icon;

            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => setDraft(option.value)}
                className={cn(
                  "flex gap-3 rounded-md border p-3 text-left transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  isSelected
                    ? "border-foreground/30 bg-muted"
                    : "border-border hover:bg-muted/50",
                )}
              >
                <Icon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    ICON_TONE[option.actor],
                  )}
                />
                <span className="flex-1">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {option.label}
                    {option.value === mode && (
                      <span className="text-xs font-normal text-muted-foreground">
                        Current
                      </span>
                    )}
                  </span>
                  <span className="mt-1 block text-sm text-muted-foreground">
                    {option.description}
                  </span>
                </span>
                {isSelected && <Check className="mt-0.5 size-4 shrink-0" />}
              </button>
            );
          })}
        </div>

        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            disabled={draft === mode}
            onClick={() => {
              onModeChange(draft);
              setOpen(false);
            }}
          >
            Switch mode
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
