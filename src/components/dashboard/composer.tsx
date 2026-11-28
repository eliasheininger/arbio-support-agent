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
  onSend: (body: string) => void;
}

/**
 * The operator's way in.
 *
 * Built on shadcn's InputGroup rather than a Textarea inside a hand-styled
 * div: the group owns the border, the radius and the focus ring, and treats
 * the toolbar row as part of the control. Styling those by hand is what made
 * the corners and focus state come out wrong.
 */
export function Composer({ mode, onModeChange, onSend }: ComposerProps) {
  const [draft, setDraft] = useState("");
  const placeholder =
    mode === "auto"
      ? "Write a message to intervene"
      : "Write a message to the guest";

  const canSend = draft.trim().length > 0;

  function send() {
    if (!canSend) return;
    onSend(draft.trim());
    setDraft("");
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <InputGroup
        // The grey of the selected row in the conversation list, so the
        // composer reads as part of the same surface, but translucent and
        // blurred: the thread scrolls underneath and should stay visible.
        // No border — the fill alone separates it from the thread.
        //
        // InputGroup dims and greys itself when it contains a disabled
        // element — meant for a disabled control, but the disabled send
        // button triggers it and washes out the whole composer. The input
        // itself is never disabled, so opt out.
        className="rounded-lg border-0 bg-muted/75 backdrop-blur-md has-disabled:bg-muted/75 has-disabled:opacity-100 dark:bg-muted/75 dark:has-disabled:bg-muted/75"
      >
        <InputGroupTextarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends, Shift+Enter writes a new line — what anyone coming
            // from a chat client expects. IME composition must not send.
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              send();
            }
          }}
          placeholder={placeholder}
          aria-label={placeholder}
          className="min-h-14 text-xs leading-[18px]"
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
              disabled={!canSend}
              className="rounded-full bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </InputGroupButton>
          </div>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
