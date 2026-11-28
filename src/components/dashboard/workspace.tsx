"use client";

import { PanelLeft, PanelRight } from "lucide-react";
import { cn } from "cn";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ChatPanel } from "@/components/dashboard/chat-panel";
import { ContextPanel } from "@/components/dashboard/context-panel";
import { ConversationNav } from "@/components/dashboard/conversation-nav";
import type {
  ActiveAction,
  ApprovalRequest,
  Conversation,
  ConversationMode,
  Message,
} from "@/lib/domain/types";
import { localTimestamp } from "@/lib/time";
import { toDashboardConversation } from "@/lib/conversations/to-dashboard";
import type { Conversation as StoredConversation } from "@/lib/conversations/types";

const PANES_STORAGE_KEY = "arbio:dashboard:panes";

/**
 * How long an approved vendor request takes to come back.
 *
 * A stand-in for the real integration: today nothing actually calls a plumber,
 * so the dashboard fakes the callback to show the full lifecycle. When the
 * agent runtime owns this, the completion arrives from the store instead and
 * this constant goes away.
 */
const VENDOR_CALLBACK_MS = 6000;

/** How often the dashboard asks the gateway what it has recorded. */
const LIVE_POLL_MS = 2000;

/**
 * The conversations the gateway has actually recorded.
 *
 * Polled rather than streamed: at this scale an interval is far less
 * machinery than an SSE channel that then has to be kept working. The raw
 * response is compared before parsing, so an unchanged transcript costs
 * nothing and does not re-render the thread every two seconds.
 *
 * Returns null until the first reply, which lets the caller tell "not loaded
 * yet" apart from "loaded, and there is nothing there".
 */
function useLiveConversations(): Conversation[] | null {
  const [live, setLive] = useState<Conversation[] | null>(null);
  const lastPayload = useRef<string>("");

  useEffect(() => {
    let cancelled = false;

    async function tick() {
      try {
        const response = await fetch("/api/conversations");
        if (!response.ok) return;
        const text = await response.text();
        if (cancelled || text === lastPayload.current) return;
        lastPayload.current = text;
        const data = JSON.parse(text) as {
          conversations: StoredConversation[];
        };
        setLive(data.conversations.map(toDashboardConversation));
      } catch {
        // A dev-server restart or a dropped request. The next tick retries;
        // the dashboard keeps showing what it last had rather than blanking.
      }
    }

    void tick();
    const timer = setInterval(() => void tick(), LIVE_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  return live;
}

interface Panes {
  nav: boolean;
  context: boolean;
}

const DEFAULT_PANES: Panes = { nav: true, context: true };

/**
 * Which panes are open, remembered across reloads.
 *
 * Read through `useSyncExternalStore` rather than an effect: the server has no
 * localStorage, so the first paint has to use the defaults and only then swap
 * to the stored value. Doing that in an effect would either flash or trip a
 * hydration mismatch.
 */
let panesCache: Panes = DEFAULT_PANES;
const panesListeners = new Set<() => void>();

function subscribeToPanes(onChange: () => void) {
  panesListeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    panesListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function readPanes(): Panes {
  try {
    const raw = window.localStorage.getItem(PANES_STORAGE_KEY);
    if (!raw) return panesCache;
    const parsed = JSON.parse(raw) as Partial<Panes>;
    const next: Panes = {
      nav: typeof parsed.nav === "boolean" ? parsed.nav : DEFAULT_PANES.nav,
      context:
        typeof parsed.context === "boolean"
          ? parsed.context
          : DEFAULT_PANES.context,
    };
    // getSnapshot must be referentially stable, so only swap on real change.
    if (next.nav !== panesCache.nav || next.context !== panesCache.context) {
      panesCache = next;
    }
    return panesCache;
  } catch {
    // Private mode or blocked storage: fall back to the defaults.
    return panesCache;
  }
}

function serverPanes(): Panes {
  return DEFAULT_PANES;
}

function writePanes(next: Panes) {
  panesCache = next;
  try {
    window.localStorage.setItem(PANES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Pane state is a convenience, never a reason to fail.
  }
  panesListeners.forEach((listener) => listener());
}

type ApprovalStatus = ApprovalRequest["status"];

interface WorkspaceProps {
  conversations: Conversation[];
  defaultConversationId: string;
}

/**
 * The three-pane shell.
 *
 * Both side panes drag to resize and collapse out of the way — ⌘B for the
 * conversation list, ⌘J for the context panel — and which ones are open
 * survives a reload. Resizing is handled by react-resizable-panels through
 * the shadcn `Resizable` wrappers.
 */
export function Workspace({
  conversations,
  defaultConversationId,
}: WorkspaceProps) {
  const [selectedId, setSelectedId] = useState(defaultConversationId);
  const panes = useSyncExternalStore(subscribeToPanes, readPanes, serverPanes);
  const { nav: navOpen, context: contextOpen } = panes;

  const toggleNav = useCallback(
    () => writePanes({ ...panesCache, nav: !panesCache.nav }),
    [],
  );
  const toggleContext = useCallback(
    () => writePanes({ ...panesCache, context: !panesCache.context }),
    [],
  );

  // Approval decisions are local for now; they will move to the store once
  // the agent runtime can act on them.
  const [decisions, setDecisions] = useState<Record<string, ApprovalStatus>>(
    {},
  );

  // Mode is per conversation: taking one off the agent leaves the others alone.
  const [modes, setModes] = useState<Record<string, ConversationMode>>({});

  // What an approval produced: the line the agent sent the guest, and the work
  // it is now carrying out. Local until the agent runtime owns this.
  const [outcomes, setOutcomes] = useState<
    Record<string, { messages: Message[]; actions: ActiveAction[] }>
  >({});

  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(window.clearTimeout), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key === "b") {
        event.preventDefault();
        toggleNav();
      } else if (key === "j") {
        event.preventDefault();
        toggleContext();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleNav, toggleContext]);

  /**
   * Every conversation with the local decisions applied, not just the open
   * one — the navigation needs to know which conversations have work running
   * so it can say so.
   */
  const live = useLiveConversations();
  // Real conversations once there are any; the seeded ones until then, so the
  // dashboard is never blank and the approval walkthrough still has somewhere
  // to live.
  const source = live && live.length > 0 ? live : conversations;

  const merged = useMemo(
    () =>
      source.map((conversation) => {
        const outcome = outcomes[conversation.id];
        const status = decisions[conversation.approval?.id ?? ""];
        return {
          ...conversation,
          mode: modes[conversation.id] ?? conversation.mode,
          messages: outcome
            ? [...conversation.messages, ...outcome.messages]
            : conversation.messages,
          activeActions: outcome
            ? [...conversation.activeActions, ...outcome.actions]
            : conversation.activeActions,
          approval:
            conversation.approval && status
              ? { ...conversation.approval, status }
              : conversation.approval,
        };
      }),
    [source, outcomes, decisions, modes],
  );

  const selected = useMemo(
    () => merged.find((c) => c.id === selectedId) ?? merged[0],
    [merged, selectedId],
  );

  const decide = useCallback((id: string, status: ApprovalStatus) => {
    setDecisions((current) => ({ ...current, [id]: status }));
  }, []);

  /**
   * Approving is not just a state flip: the agent tells the guest what is
   * happening and starts the work, which the operator then watches in the
   * context panel. No time is promised — only that it is under way.
   */
  const approve = useCallback(
    (conversation: Conversation, approval: ApprovalRequest) => {
      decide(approval.id, "approved");

      const subject = approval.subject.toLowerCase();
      const startedAt = localTimestamp();

      const message: Message = {
        id: `${approval.id}-confirmation`,
        kind: "text",
        author: "agent",
        body: `We are contacting a ${subject} for you — I will confirm as soon as it is arranged.`,
        sentAt: startedAt,
      };

      const action: ActiveAction = {
        id: `${approval.id}-active`,
        action: approval.action,
        label: `Contacting ${subject}`,
        outcomeLabel: `Contacted ${subject}`,
        detail: approval.party
          ? [approval.party.name, approval.party.detail]
              .filter(Boolean)
              .join(" · ")
          : undefined,
        startedAt,
        status: "in_progress",
      };

      setOutcomes((current) => {
        const previous = current[conversation.id] ?? {
          messages: [],
          actions: [],
        };
        return {
          ...current,
          [conversation.id]: {
            messages: [...previous.messages, message],
            actions: [...previous.actions, action],
          },
        };
      });

      // The vendor comes back: the action settles and the agent relays what it
      // was told. Relaying a confirmed time is fine — inventing one is not.
      const timer = window.setTimeout(() => {
        const completedAt = localTimestamp();

        setOutcomes((current) => {
          const previous = current[conversation.id];
          if (!previous) return current;
          return {
            ...current,
            [conversation.id]: {
              messages: [
                ...previous.messages,
                {
                  id: `${approval.id}-update`,
                  kind: "text",
                  author: "agent",
                  body: `The ${subject} has confirmed — they will be with you in about 30 minutes.`,
                  sentAt: completedAt,
                },
              ],
              actions: previous.actions.map((existing) =>
                existing.id === action.id
                  ? {
                      ...existing,
                      status: "done" as const,
                      completedAt,
                      update: "Arriving in about 30 minutes",
                    }
                  : existing,
              ),
            },
          };
        });
      }, VENDOR_CALLBACK_MS);

      timers.current.push(timer);
    },
    [decide],
  );

  const setMessageStatus = useCallback(
    (
      conversationId: string,
      messageId: string,
      status: NonNullable<Message["status"]>,
    ) => {
      setOutcomes((current) => {
        const previous = current[conversationId];
        if (!previous) return current;
        return {
          ...current,
          [conversationId]: {
            ...previous,
            messages: previous.messages.map((message) =>
              message.id === messageId ? { ...message, status } : message,
            ),
          },
        };
      });
    },
    [],
  );

  /**
   * An operator writing to the guest themselves.
   *
   * The message goes into the transcript straight away so the screen stays
   * responsive, then the gateway call catches up. Seeded conversations have no
   * `waId` — the gateway has never heard of them — so for those the send stops
   * at the transcript rather than posting a request that can only 409.
   */
  const sendMessage = useCallback(
    (body: string) => {
      const conversation = selected;
      const sentAt = localTimestamp();
      const messageId = `operator-${sentAt}-${body.length}`;

      // Writing to the guest yourself is the handover. Leaving the agent on
      // auto would have the two of them answering over each other.
      if (conversation.mode === "auto") {
        setModes((current) => ({ ...current, [conversation.id]: "manual" }));
      }

      const message: Message = {
        id: messageId,
        kind: "text",
        author: "operator",
        body,
        sentAt,
        status: conversation.waId ? "sending" : "sent",
      };

      setOutcomes((current) => {
        const previous = current[conversation.id] ?? {
          messages: [],
          actions: [],
        };
        return {
          ...current,
          [conversation.id]: {
            ...previous,
            messages: [...previous.messages, message],
          },
        };
      });

      if (!conversation.waId) return;

      void fetch("/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ waId: conversation.waId, body }),
      })
        .then((response) =>
          setMessageStatus(
            conversation.id,
            messageId,
            response.ok ? "sent" : "failed",
          ),
        )
        .catch(() => setMessageStatus(conversation.id, messageId, "failed"));
    },
    [selected, setMessageStatus],
  );

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      className="h-full bg-background"
    >
      {navOpen && (
        <>
          <ResizablePanel defaultSize="19%" minSize="14%" maxSize="30%">
            <ConversationNav
              conversations={merged}
              selectedId={selected.id}
              onSelect={setSelectedId}
            />
          </ResizablePanel>
          <ResizableHandle className="bg-transparent transition-colors hover:bg-border" />
        </>
      )}

      <ResizablePanel minSize="40%">
        {/* When a side pane closes, keep its gutter so the card keeps the
            same inset it has at the top and bottom. */}
        <div
          className={cn(
            "h-full py-5",
            !navOpen && "pl-5",
            !contextOpen && "pr-5",
          )}
        >
          <ChatPanel
            conversation={selected}
            onApprove={() => {
              if (selected.approval) approve(selected, selected.approval);
            }}
            onDecline={(id) => decide(id, "declined")}
            onSend={sendMessage}
            onModeChange={(mode) =>
              setModes((current) => ({ ...current, [selected.id]: mode }))
            }
            headerStart={
              <PaneToggle
                side="left"
                open={navOpen}
                onToggle={toggleNav}
                className="-ml-1"
              />
            }
            headerEnd={
              <PaneToggle
                side="right"
                open={contextOpen}
                onToggle={toggleContext}
                className="-mr-1"
              />
            }
          />
        </div>
      </ResizablePanel>

      {contextOpen && (
        <>
          <ResizableHandle className="bg-transparent transition-colors hover:bg-border" />
          <ResizablePanel defaultSize="24%" minSize="18%" maxSize="36%">
            <ContextPanel conversation={selected} />
          </ResizablePanel>
        </>
      )}
    </ResizablePanelGroup>
  );
}

function PaneToggle({
  side,
  open,
  onToggle,
  className,
}: {
  side: "left" | "right";
  open: boolean;
  onToggle: () => void;
  className?: string;
}) {
  const Icon = side === "left" ? PanelLeft : PanelRight;
  const noun = side === "left" ? "conversations" : "details";
  const label = `${open ? "Hide" : "Show"} ${noun}`;
  const shortcut = side === "left" ? "\u2318B" : "\u2318J";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onToggle}
            aria-label={label}
            className={className}
          >
            <Icon />
          </Button>
        }
      />
      <TooltipContent>
        {label} ({shortcut})
      </TooltipContent>
    </Tooltip>
  );
}
