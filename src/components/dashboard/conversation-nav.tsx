import { CircleAlert, CircleCheck, CircleDot } from "lucide-react";
import { cn } from "cn";

import { ScrollArea } from "@/components/ui/scroll-area";

import {
  CONVERSATION_SECTIONS,
  type Conversation,
  type ConversationStatus,
} from "@/lib/domain/types";

/**
 * A mark per bucket, so the three groups are told apart at a glance rather
 * than by reading three headings. Shape carries the meaning — an exclamation
 * for work waiting, a tick for finished — so it still reads without colour.
 */
const SECTION_ICON: Record<ConversationStatus, typeof CircleDot> = {
  needs_attention: CircleAlert,
  ongoing: CircleDot,
  closed: CircleCheck,
};

interface ConversationNavProps {
  conversations: Conversation[];
  selectedId: string;
  onSelect: (id: string) => void;
}

/**
 * The left pane: every open conversation, grouped by how much it needs a
 * human. Switching rows swaps the thread and the context panel.
 */
export function ConversationNav({
  conversations,
  selectedId,
  onSelect,
}: ConversationNavProps) {
  return (
    <ScrollArea className="h-full">
      <nav
        aria-label="Conversations"
        className="flex flex-col gap-6 py-5 pr-3 pl-[21px]"
      >
        {CONVERSATION_SECTIONS.map((section) => {
          const items = conversations.filter(
            (c) => c.status === section.status,
          );
          if (items.length === 0) return null;

          return (
            <section key={section.status}>
              <h2 className="flex items-center gap-1.5 px-2 text-sm leading-6 font-medium text-label">
                {(() => {
                  const Icon = SECTION_ICON[section.status];
                  return <Icon aria-hidden className="size-3.5 shrink-0" />;
                })()}
                {/* Clipped, not wrapped: a two-line "Need Attention" pushes
                    the rows below it out of step with the other sections and
                    turns a scannable list into a ragged one. The icon stays
                    whole, so the bucket is still readable once the words
                    are not. */}
                <span className="truncate">{section.label}</span>
              </h2>
              <ul className="mt-[11px] flex flex-col">
                {items.map((conversation) => {
                  const isSelected = conversation.id === selectedId;
                  // A conversation the agent is actively working on says so,
                  // whether or not anyone has read it yet.
                  const running = conversation.activeActions.some(
                    (action) => action.status === "in_progress",
                  );
                  return (
                    <li key={conversation.id}>
                      <button
                        type="button"
                        onClick={() => onSelect(conversation.id)}
                        aria-current={isSelected ? "true" : undefined}
                        className={cn(
                          "flex h-[41px] w-full items-center justify-between gap-2 rounded-md px-2 text-left text-sm transition-colors",
                          "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          isSelected ? "bg-muted" : "hover:bg-muted/60",
                        )}
                      >
                        <span className="truncate">{conversation.title}</span>
                        {(conversation.unread || running) && (
                          <span
                            className="relative flex size-2 shrink-0"
                            aria-label={
                              running ? "Action in progress" : "Unread messages"
                            }
                          >
                            {running && (
                              <span className="absolute inline-flex size-full animate-ping rounded-full bg-unread opacity-75" />
                            )}
                            <span className="relative inline-flex size-2 rounded-full bg-unread" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </nav>
    </ScrollArea>
  );
}
