"use client";

import * as React from "react";
import {
  Bot,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Copy,
  MessageSquare,
  MoreHorizontal,
  RotateCcw,
  Trash2,
  UserRound,
} from "lucide-react";
import { cn } from "cn";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ActorDot } from "@/components/dashboard/actor-tag";

import {
  agentReplyOwedSince,
  attentionStatus,
  conversationMark,
} from "@/lib/domain/actors";
import { usePendingAgentReply } from "@/hooks/use-pending-agent-reply";
import {
  CONVERSATION_SECTIONS,
  type Conversation,
  type ConversationMode,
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
  selectedId?: string;
  onSelect: (id: string) => void;
  /** Row-menu actions. Each one acts on the row, not on the open thread. */
  onCloseTicket: (conversation: Conversation) => void;
  onReopenTicket: (conversation: Conversation) => void;
  onModeChange: (conversation: Conversation, mode: ConversationMode) => void;
  onDeleteChat: (conversation: Conversation) => void;
}

/**
 * The per-row menu.
 *
 * Kept out of the row button, because a menu inside a button is not a thing
 * the keyboard or the accessibility tree can make sense of. It sits beside
 * it and only appears on hover, on keyboard focus, or while it is open —
 * fourteen permanent "..." buttons would be louder than the list itself.
 */
function RowMenu({
  conversation,
  onCloseTicket,
  onReopenTicket,
  onModeChange,
  onDeleteChat,
}: {
  conversation: Conversation;
  onCloseTicket: (conversation: Conversation) => void;
  onReopenTicket: (conversation: Conversation) => void;
  onModeChange: (conversation: Conversation, mode: ConversationMode) => void;
  onDeleteChat: (conversation: Conversation) => void;
}) {
  const closed = conversation.status === "closed";
  const manual = conversation.mode === "manual";
  // Closing is refused while a person still owes the case something, so the
  // item says so up front rather than letting the click fail.
  const blocked =
    conversation.approval?.status === "pending" ||
    conversation.activeActions.some((a) => a.status === "in_progress");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`Actions for ${conversation.title}`}
            onClick={(event) => event.stopPropagation()}
            className={cn(
              "absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md",
              "text-muted-foreground transition-colors hover:bg-black/5 hover:text-foreground",
              "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100",
              "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            )}
          />
        }
      >
        <MoreHorizontal className="size-4" />
      </DropdownMenuTrigger>

      <DropdownMenuContent>
        <DropdownMenuItem
          onClick={() => onModeChange(conversation, manual ? "auto" : "manual")}
        >
          {manual ? (
            <Bot className="text-agent" />
          ) : (
            <UserRound className="text-human" />
          )}
          {manual ? "Hand back to agent" : "Take over"}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        {closed ? (
          <DropdownMenuItem onClick={() => onReopenTicket(conversation)}>
            <RotateCcw />
            Reopen ticket
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={blocked}
            onClick={() => onCloseTicket(conversation)}
          >
            <CircleCheck />
            {blocked ? "Close ticket (work open)" : "Close ticket"}
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() =>
            void navigator.clipboard?.writeText(conversation.waId)
          }
        >
          <Copy />
          Copy number
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() =>
            window.open(
              `https://wa.me/${conversation.waId}`,
              "_blank",
              "noopener,noreferrer",
            )
          }
        >
          <MessageSquare />
          Open in WhatsApp
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          variant="destructive"
          onClick={() => onDeleteChat(conversation)}
        >
          <Trash2 />
          Delete chat
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The left pane: every open conversation, grouped by how much it needs a
 * human. Switching rows swaps the thread and the context panel.
 */
export function ConversationNav({
  conversations,
  selectedId,
  onSelect,
  onCloseTicket,
  onReopenTicket,
  onModeChange,
  onDeleteChat,
}: ConversationNavProps) {
  // The Closed section opens by itself when the operator lands on a closed
  // case, so its row is not hidden — once, on arriving, and from then on the
  // header is theirs to fold. It used to be forced open for as long as a
  // closed case was selected, and since the dashboard opens on the most
  // recent case, which is often a closed one, the header did nothing at all.
  const selectedIsClosed = conversations.some(
    (c) => c.id === selectedId && attentionStatus(c) === "closed",
  );
  const [closedOpen, setClosedOpen] = React.useState(selectedIsClosed);
  const [openedFor, setOpenedFor] = React.useState(
    selectedIsClosed ? selectedId : undefined,
  );
  if (selectedIsClosed && openedFor !== selectedId) {
    // Adjusting state while rendering, guarded so it runs once per arrival:
    // the React-documented way to react to a prop change without an effect
    // painting the folded state for a frame first.
    setOpenedFor(selectedId);
    setClosedOpen(true);
  }
  return (
    <ScrollArea className="h-full">
      <nav
        aria-label="Conversations"
        // pt-[39px] puts the first section heading on the same line as the
        // conversation title in the centre pane, rather than 19px above it.
        // That pane starts 20px down (the shell's py-5), then 1px of card
        // border and 16px of header padding, and its title sits 2px lower
        // again because the 28px pane toggle beside it is the taller child.
        className="flex flex-col gap-6 pt-[39px] pr-3 pb-5 pl-[21px]"
      >
        {CONVERSATION_SECTIONS.map((section) => {
          // Bucketed by the same rule that colours the dot, so a row under
          // Need Attention is always orange and an orange row is always here.
          const items = conversations.filter(
            (c) => attentionStatus(c) === section.status,
          );
          if (items.length === 0) return null;

          const list = (
              <ul className="mt-[11px] flex flex-col">
                {items.map((conversation) => {
                  const isSelected = conversation.id === selectedId;
                  return (
                    <li
                      key={conversation.id}
                      className="group/row relative"
                    >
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
                        <RowMark conversation={conversation} />
                      </button>
                      <RowMenu
                        conversation={conversation}
                        onCloseTicket={onCloseTicket}
                        onReopenTicket={onReopenTicket}
                        onModeChange={onModeChange}
                        onDeleteChat={onDeleteChat}
                      />
                    </li>
                  );
                })}
              </ul>
          );

          // Closed cases are history: folded away under a count, so the list
          // leads with what still needs doing. See `closedOpen` for when it
          // opens by itself.
          if (section.status === "closed") {
            return (
              <Collapsible
                key={section.status}
                open={closedOpen}
                onOpenChange={setClosedOpen}
                render={<section />}
              >
                <h2 className="text-sm leading-6 font-medium text-label">
                  <CollapsibleTrigger className="group/closed flex w-full items-center gap-1.5 rounded-md px-2 text-left transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
                {(() => {
                  const Icon = SECTION_ICON[section.status];
                  return (
                    <Icon
                      aria-hidden
                      className={cn(
                        "size-3.5 shrink-0",
                        // Orange because somebody has to do something —
                        // the same orange as every other "your move" mark on
                        // the screen. Ongoing and Closed stay grey: they say
                        // where a case is, not whose move it is.
                      )}
                    />
                  );
                })()}
                {/* Clipped, not wrapped: a two-line "Need Attention" pushes
                    the rows below it out of step with the other sections and
                    turns a scannable list into a ragged one. The icon stays
                    whole, so the bucket is still readable once the words
                    are not. */}
                <span className="truncate">{section.label}</span>

                    <span className="shrink-0 text-timestamp tabular-nums">
                      {items.length}
                    </span>
                    <ChevronRight
                      aria-hidden
                      className="ml-auto size-3.5 shrink-0 transition-transform duration-200 group-data-[panel-open]/closed:rotate-90 motion-reduce:transition-none"
                    />
                  </CollapsibleTrigger>
                </h2>
                <CollapsibleContent>{list}</CollapsibleContent>
              </Collapsible>
            );
          }

          return (
            <section key={section.status}>
              <h2 className="flex items-center gap-1.5 px-2 text-sm leading-6 font-medium text-label">
                {(() => {
                  const Icon = SECTION_ICON[section.status];
                  return (
                    <Icon
                      aria-hidden
                      className={cn(
                        "size-3.5 shrink-0",
                        // Orange because somebody has to do something —
                        // the same orange as every other "your move" mark on
                        // the screen. Ongoing and Closed stay grey: they say
                        // where a case is, not whose move it is.
                        section.status === "needs_attention" && "text-human",
                      )}
                    />
                  );
                })()}
                {/* Clipped, not wrapped: a two-line "Need Attention" pushes
                    the rows below it out of step with the other sections and
                    turns a scannable list into a ragged one. The icon stays
                    whole, so the bucket is still readable once the words
                    are not. */}
                <span className="truncate">{section.label}</span>
                {/* The same count the Closed heading carries, so every
                    section says how big it is at a glance. */}
                <span className="shrink-0 text-timestamp tabular-nums">
                  {items.length}
                </span>
              </h2>
              {list}
            </section>
          );
        })}
      </nav>
    </ScrollArea>
  );
}

/**
 * The dot at the end of a row: whose move the conversation is on.
 *
 * Its own component because whether the agent is replying right now depends
 * on the clock, through the same hook that draws the typing dots in the
 * thread, and a hook needs a component per row. The rule itself is
 * `conversationMark`.
 */
function RowMark({ conversation }: { conversation: Conversation }) {
  const replying = usePendingAgentReply(agentReplyOwedSince(conversation));
  const mark = conversationMark(conversation, replying);
  if (!mark) return null;
  return (
    <span
      // The dot and the menu button want the same corner, so the dot gives
      // way on hover rather than the two of them sharing the space.
      className="flex shrink-0 items-center transition-opacity group-hover/row:opacity-0 group-has-data-popup-open/row:opacity-0"
    >
      <ActorDot actor={mark.actor} state={mark.state} />
      <span className="sr-only">{mark.label}</span>
    </span>
  );
}
