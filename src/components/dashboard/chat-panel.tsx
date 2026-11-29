"use client";

import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ApprovalCard } from "@/components/dashboard/approval-card";
import { CloseCard } from "@/components/dashboard/close-card";
import { Composer } from "@/components/dashboard/composer";
import { HandoverCard } from "@/components/dashboard/handover-card";
import { MessageThread } from "@/components/dashboard/message-thread";
import { usePendingAgentReply } from "@/hooks/use-pending-agent-reply";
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
  /** Delete this conversation. */
  onDeleteChat?: () => void;
  /** Sits before the title — the conversation-list toggle. */
  headerStart?: ReactNode;
  /** Sits at the far end of the header — the context-panel toggle. */
  headerEnd?: ReactNode;
}

/** Breathing room between the last message and the pinned stack below it. */
const THREAD_BOTTOM_GAP = 16;

/**
 * How far the frost tails off below the bar before the thread reads clear.
 * Doubles as the resting gap above the first message, so nothing sits in the
 * haze until the operator actually scrolls.
 */
const HEADER_FADE = 24;

/**
 * The frost is three backdrop filters stacked, each blurring harder and
 * stopping sooner than the one under it. A single blur with a hard edge
 * leaves a seam where it ends; graduating it this way lets a message go from
 * sharp to unreadable as it slides up behind the bar.
 *
 * `reach` is a fraction of HEADER_FADE — how far past the bar the layer
 * extends. `stop` is where its mask starts falling off, in percent of its
 * own height.
 */
const FROST_LAYERS = [
  { blur: 1, reach: 1, stop: 35 },
  { blur: 4, reach: 0.65, stop: 55 },
  { blur: 10, reach: 0.3, stop: 70 },
] as const;

/**
 * One measure for the thread, the approval card and the composer, so all
 * three share the same edges instead of the conversation running wider than
 * the controls beneath it.
 */
const STACK_WIDTH = "mx-auto w-full max-w-3xl";

/**
 * Track an element's height.
 *
 * Both the bar and the pinned stack float over the thread, and both change
 * height with their contents — a wrapped title, an approval card with three
 * lines of rationale. Measuring them lets the thread reserve exactly that
 * much room and never park a message where it cannot be read.
 * ResizeObserver fires once on observe, which gives the first measurement
 * without setting state from the effect body.
 */
function useOverlayHeight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return [ref, height] as const;
}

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
  onDeleteChat,
  headerStart,
  headerEnd,
}: ChatPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [headerRef, headerHeight] = useOverlayHeight<HTMLDivElement>();
  const [pinnedRef, pinnedHeight] = useOverlayHeight<HTMLDivElement>();

  // A reply is owed when the guest spoke last and the agent holds the
  // conversation. Not in manual mode: the server still runs the turn there but
  // holds the reply back, so nothing would ever replace the dots. A pending
  // approval does not stop it — the agent still answers the guest while the
  // decision waits.
  const last = conversation.messages.at(-1);
  const agentTyping = usePendingAgentReply(
    last?.author === "tenant" && conversation.mode === "auto"
      ? last.sentAt
      : undefined,
  );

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
    // the new message, so the height is already right. The overlay heights are
    // dependencies because the approval card appearing or clearing changes the
    // padding, and so the distance to the bottom.
    viewport.scrollTop = viewport.scrollHeight;
    // agentTyping too: the dots are the reply's placeholder, and one below the
    // fold says nothing.
  }, [messageCount, photoCount, conversation.id, pinnedHeight, headerHeight, agentTyping]);

  return (
    <div
      ref={panelRef}
      className="relative flex h-full min-h-0 flex-col rounded-md border border-border bg-card"
    >
      <ScrollArea
        className="min-h-0 flex-1"
        // Keep the scrollbar between the bar and the pinned stack instead of
        // running it the full height of the card, behind both.
        style={
          {
            "--scrollbar-inset-top": `${headerHeight}px`,
            "--scrollbar-inset-bottom": `${pinnedHeight + THREAD_BOTTOM_GAP}px`,
          } as React.CSSProperties
        }
      >
        <div
          className="px-6"
          style={{
            paddingTop: headerHeight + HEADER_FADE,
            paddingBottom: pinnedHeight + THREAD_BOTTOM_GAP,
          }}
        >
          <div className={cn(STACK_WIDTH, "flex flex-col gap-4")}>
            <MessageThread
              messages={conversation.messages}
              agentTyping={agentTyping}
            />
          </div>
        </div>
      </ScrollArea>

      {/* The bar floats over the thread rather than sitting above it, so a
          message frosts over as it scrolls away instead of being guillotined
          at a hard edge. */}
      <div
        ref={headerRef}
        className="pointer-events-none absolute inset-x-0 top-0 z-20"
      >
        {FROST_LAYERS.map(({ blur, reach, stop }) => {
          const fade = `linear-gradient(to bottom, #000 ${stop}%, transparent)`;
          return (
            <div
              key={blur}
              aria-hidden
              className="absolute inset-x-0 top-0 rounded-t-md"
              style={{
                bottom: -HEADER_FADE * reach,
                backdropFilter: `blur(${blur}px)`,
                WebkitBackdropFilter: `blur(${blur}px)`,
                maskImage: fade,
                WebkitMaskImage: fade,
              }}
            />
          );
        })}
        {/* The card's own colour over the blur, so the haze reads as the
            panel surface rather than a grey smudge, and the title keeps its
            contrast whatever is passing underneath. */}
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 rounded-t-md bg-linear-to-b from-card/85 via-card/60 to-transparent"
          style={{ bottom: -HEADER_FADE }}
        />
        <header className="pointer-events-auto relative flex items-center gap-2 px-6 pt-4 pb-2">
          {headerStart}
          {/* The conversation's own name, at the same weight and size as the
              list it was picked from — a page title shouting "Live Chat" tells
              an operator nothing they did not already know. */}
          <h1 className="truncate text-sm leading-6 font-medium">
            {conversation.title}
          </h1>
          {(onDeleteChat || headerEnd) && (
            <div className="ml-auto flex items-center gap-1">
              {onDeleteChat && (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={onDeleteChat}
                        aria-label="Delete chat"
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 />
                      </Button>
                    }
                  />
                  <TooltipContent>Delete chat</TooltipContent>
                </Tooltip>
              )}
              {headerEnd}
            </div>
          )}
        </header>
      </div>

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
          {/* The agent's "is this done?" shows in manual mode only, and never
              beside a pending approval — the agent will not propose closing
              while something is still open. The returning-guest question
              shows in either mode: it is asked of a person whoever answers. */}
          {conversation.closeSuggestion &&
            (conversation.mode === "manual" ||
              conversation.closeSuggestion.kind === "returning") && (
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
