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

/** How often the dashboard asks the gateway what it has recorded. */
const LIVE_POLL_MS = 2000;

/**
 * Has the gateway echoed this message back to us?
 *
 * An operator's message is shown immediately so the thread feels responsive,
 * and the same message then returns from the store on the next poll. Without
 * this the two sit side by side and every manual reply looks like it was sent
 * twice. Matched on author and text, because the store mints its own id and
 * cannot know the one we invented.
 */
function alreadyStored(local: Message, stored: Message[]): boolean {
  if (local.kind !== "text") return false;
  return stored.some(
    (candidate) =>
      candidate.kind === "text" &&
      candidate.author === local.author &&
      candidate.body === local.body,
  );
}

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
      } catch (cause) {
        // A dev-server restart or a dropped request: the next tick retries and
        // the dashboard keeps what it last had. Logged because swallowing it
        // silently makes the fallback to seeded data look like a mystery
        // rather than a failed fetch.
        console.error("[dashboard] live conversations unavailable", cause);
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
            ? [
                ...conversation.messages,
                ...outcome.messages.filter(
                  (local) => !alreadyStored(local, conversation.messages),
                ),
              ]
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
  /**
   * Let an approval through.
   *
   * The server owns what happens next: it records the decision, starts the
   * work, and tells the guest. The card is cleared here straight away so the
   * click feels immediate, and the next poll brings back the real action and
   * the real message rather than a guess at them.
   */
  const decideApproval = useCallback(
    (approvalId: string, decision: "approved" | "declined") => {
      decide(approvalId, decision);
      void fetch("/api/approvals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ approvalId, decision }),
      }).catch((cause) => {
        // The optimistic clear was wrong; the next poll puts the card back.
        console.error("[dashboard] deciding the approval failed", cause);
      });
    },
    [decide],
  );

  /**
   * Record how an approved action turned out.
   *
   * The server relays the text to the guest and settles the action; the next
   * poll brings both back. Nothing else can know a plumber said 16:00.
   */
  const completeAction = useCallback((actionId: string, update: string) => {
    void fetch("/api/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actionId, update }),
    }).catch((cause) => {
      console.error("[dashboard] recording the outcome failed", cause);
    });
  }, []);

  /**
   * Take an action the agent was waiting on onto a person's desk.
   *
   * The agent sent an email and is waiting to read the answer. When the
   * answer does not come, somebody has to chase it — this is that move. The
   * next poll brings it back as a human task under "Needs you", with the
   * outcome box on it.
   */
  const takeOverAction = useCallback((actionId: string) => {
    void fetch("/api/actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ actionId, takeOver: true }),
    }).catch((cause) => {
      console.error("[dashboard] taking the action over failed", cause);
    });
  }, []);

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
            onApprove={(id) => decideApproval(id, "approved")}
            onDecline={(id) => decideApproval(id, "declined")}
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
            <ContextPanel
              conversation={selected}
              onCompleteAction={completeAction}
              onTakeOverAction={takeOverAction}
            />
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
