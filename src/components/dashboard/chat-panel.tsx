"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";

import { ScrollArea } from "@/components/ui/scroll-area";
import { ApprovalCard } from "@/components/dashboard/approval-card";
import { CloseCard } from "@/components/dashboard/close-card";
import { Composer } from "@/components/dashboard/composer";
import { HandoverCard } from "@/components/dashboard/handover-card";
import { MessageThread } from "@/components/dashboard/message-thread";
import type { Conversation, ConversationMode } from "@/lib/domain/types";

interface ChatPanelProps {
  conversation: Conversation;
  onApprove: (id: string) => void;
  onDecline: (id: string) => void;
  onModeChange: (mode: ConversationMode) => void;
  onSend: (body: string) => void;
  /** Answers to the agent's "is this done?" — see CloseCard. */
  onCloseCase: () => void;
  onHandBack: () => void;
  onDismissClose: () => void;
  /** "I've got it" on the handover card. */
  onAcknowledgeHandover: () => void;
  /** Sits before the title — the conversation-list toggle. */
  headerStart?: ReactNode;
  /** Sits at the far end of the header — the context-panel toggle. */
  headerEnd?: ReactNode;
}

/** Breathing room between the last message and the pinned stack below it. */
const THREAD_BOTTOM_GAP = 16;

/**
 * One measure for the thread, the approval card and the composer, so all
 * three share the same edges instead of the conversation running wider than
 * the controls beneath it.
 */
const STACK_WIDTH = "mx-auto w-full max-w-3xl";

/**
 * The centre pane: the live WhatsApp thread, with the pending approval and
 * the composer pinned together at the bottom.
 *
 * The approval is the whole point of the screen, so it does not scroll away
 * with the conversation — it sits above the composer until a human decides.
 */
export function ChatPanel({
  conversation,
  onApprove,
  onDecline,
  onModeChange,
  onSend,
  onCloseCase,
  onHandBack,
  onDismissClose,
  onAcknowledgeHandover,
  headerStart,
  headerEnd,
}: ChatPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef<HTMLDivElement>(null);
  const [pinnedHeight, setPinnedHeight] = useState(0);

  // Follow the conversation. A message that arrives below the fold — the
  // operator's own reply most of all — may as well not have been sent.
  const messageCount = conversation.messages.length;
  // A photo first shows as a line of text, until it is saved.
  const photoCount = conversation.messages.filter((message) => message.kind === "image").length;
  useEffect(() => {
    const viewport = panelRef.current?.querySelector(
      '[data-slot="scroll-area-viewport"]',
    );
    if (!viewport) return;
    // Set it here rather than inside requestAnimationFrame: rAF does not run
    // while the page is hidden, so a dashboard in a background tab would come
    // back showing a stale position. The effect runs after React has committed
    // the new message, so the height is already right. pinnedHeight is a
    // dependency because the approval card appearing or clearing changes the
    // padding, and so the distance to the bottom.
    viewport.scrollTop = viewport.scrollHeight;
  }, [messageCount, photoCount, conversation.id, pinnedHeight]);

  // The pinned stack overlays the thread, and its height changes with the
  // approval card (present or not, one line of rationale or three). Measure it
  // so the thread can reserve exactly that much room and never hide a message
  // behind it. ResizeObserver fires once on observe, which gives the initial
  // measurement without setting state from the effect body.
  useEffect(() => {
    const node = pinnedRef.current;
    if (!node) return;
    const observer = new ResizeObserver(() =>
      setPinnedHeight(node.offsetHeight),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={panelRef}
      className="relative flex h-full min-h-0 flex-col rounded-md border border-border bg-card"
    >
      <header className="flex shrink-0 items-center gap-2 px-6 pt-4 pb-2">
        {headerStart}
        {/* The conversation's own name, at the same weight and size as the
            list it was picked from — a page title shouting "Live Chat" tells
            an operator nothing they did not already know. */}
        <h1 className="truncate text-sm leading-6 font-medium">
          {conversation.title}
        </h1>
        {headerEnd && (
          <div className="ml-auto flex items-center">{headerEnd}</div>
        )}
      </header>

      <ScrollArea
        className="min-h-0 flex-1"
        // Stop the scrollbar above the pinned stack instead of running it
        // down behind the composer to the bottom of the card.
        style={
          {
            "--scrollbar-inset-bottom": `${pinnedHeight + THREAD_BOTTOM_GAP}px`,
          } as React.CSSProperties
        }
      >
        <div
          className="px-6 pt-4"
          style={{ paddingBottom: pinnedHeight + THREAD_BOTTOM_GAP }}
        >
          <div className={cn(STACK_WIDTH, "flex flex-col gap-4")}>
            <MessageThread messages={conversation.messages} />
          </div>
        </div>
      </ScrollArea>

      {/* Pinned above the thread: the thread scrolls underneath this. */}
      <div
        ref={pinnedRef}
        className="pointer-events-none absolute inset-x-0 bottom-0 px-6 pb-5"
      >
        <div className={cn(STACK_WIDTH, "flex flex-col gap-3")}>
          {conversation.approval?.status === "pending" && (
            <div className="pointer-events-auto">
              <ApprovalCard
                approval={conversation.approval}
                onApprove={onApprove}
                onDecline={onDecline}
              />
            </div>
          )}
          {/* Shown in either mode, unlike the close card: a handover is what
              puts the conversation into manual in the first place, so it has
              to be readable while the switch is still news. */}
          {conversation.handover &&
            !conversation.handover.acknowledgedAt && (
              <div className="pointer-events-auto">
                <HandoverCard
                  handover={conversation.handover}
                  conversation={conversation}
                  onAcknowledge={onAcknowledgeHandover}
                  onHandBack={onHandBack}
                />
              </div>
            )}
          {/* Manual mode only, and never beside a pending approval — the
              agent will not propose closing while something is still open. */}
          {conversation.mode === "manual" && conversation.closeSuggestion && (
            <div className="pointer-events-auto">
              <CloseCard
                suggestion={conversation.closeSuggestion}
                onClose={onCloseCase}
                onHandBack={onHandBack}
                onDismiss={onDismissClose}
              />
            </div>
          )}
          <div className="pointer-events-auto">
            <Composer
              mode={conversation.mode}
              onModeChange={onModeChange}
              onSend={onSend}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
