"use client";

import { ArrowUp } from "lucide-react";
import Image from "next/image";
import { useState } from "react";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import { ModeDialog } from "@/components/dashboard/mode-dialog";
import type { ConversationMode } from "@/lib/domain/types";

interface ComposerProps {
  mode: ConversationMode;
  onModeChange: (mode: ConversationMode) => void;
}

/**
 * The operator's way in.
 *
 * Built on shadcn's InputGroup rather than a Textarea inside a hand-styled
 * div: the group owns the border, the radius and the focus ring, and treats
 * the toolbar row as part of the control. Styling those by hand is what made
 * the corners and focus state come out wrong.
 */
export function Composer({ mode, onModeChange }: ComposerProps) {
  const [draft, setDraft] = useState("");
  const placeholder =
    mode === "auto"
      ? "Write a message to intervene"
      : "Write a message to the guest";

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setDraft("");
      }}
    >
      <InputGroup className="rounded-lg bg-card/75 backdrop-blur-md">
        <InputGroupTextarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-h-9 text-xs leading-[18px]"
        />
        <InputGroupAddon align="block-end" className="gap-2">
          <InputGroupButton size="icon-sm" aria-label="Attach file">
            <Image src="/icons/attach.svg" alt="" width={18} height={18} />
          </InputGroupButton>
          <div className="ml-auto flex items-center gap-2">
            <ModeDialog mode={mode} onModeChange={onModeChange} />
            <InputGroupButton
              type="submit"
              size="icon-sm"
              aria-label="Send message"
              className="rounded-full bg-foreground text-background hover:bg-foreground/90"
            >
              <ArrowUp className="size-4" />
            </InputGroupButton>
          </div>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
