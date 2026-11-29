"use client";

import Link from "next/link";
import { MessagesSquare, PanelLeft, PanelRight, Send } from "lucide-react";
import { cn } from "cn";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import type { WhatsAppMode } from "@/lib/whatsapp";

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
 * The conversations the gateway has actually recorded — the dashboard's only
 * source. Nothing here is invented: an empty store means an empty screen.
 *
 * Polled rather than streamed: at this scale an interval is far less
 * machinery than an SSE channel that then has to be kept working. The raw
 * response is compared before parsing, so an unchanged transcript costs
 * nothing and does not re-render the thread every two seconds.
 *
 * Returns null until the first reply, which lets the caller tell "not loaded
 * yet" apart from "loaded, and there is nothing there".
 */
interface LiveTranscript {
  conversations: Conversation[];
  /** Which gateway recorded them. Only the empty state needs it. */
  mode: WhatsAppMode;
}

function useLiveConversations(): LiveTranscript | null {
  const [live, setLive] = useState<LiveTranscript | null>(null);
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
          mode: WhatsAppMode;
          conversations: StoredConversation[];
        };
        setLive({
          mode: data.mode,
          conversations: data.conversations.map(toDashboardConversation),
        });
      } catch (cause) {
        // A dev-server restart or a dropped request: the next tick retries and
        // the dashboard keeps what it last had. Logged because this is the
        // dashboard's only source of conversations — swallowing it silently
        // would make a failed fetch look like an empty inbox.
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

/**
 * What the chat pane says when there is no chat to open.
 *
 * Drawn inside the same card the thread lives in, so an empty inbox still
 * reads as the dashboard — waiting for its first message — rather than as a
 * blank page with a sentence in it. Used both when the store has nothing and
 * when the operator has just deleted the last chat, so the two look alike.
 *
 * `simulatorReachable` offers the simulator as the way to make a first chat.
 * Only where the route exists: pointing an operator at a 404 is worse than
 * saying nothing.
 */
function EmptyInbox({ simulatorReachable }: { simulatorReachable: boolean }) {
  return (
    <div className="flex max-w-sm flex-col items-center text-center">
      <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
        <MessagesSquare className="size-5" aria-hidden />
      </div>
      <h2 className="mt-4 text-base font-medium text-foreground">
        No conversations yet
      </h2>
      <p className="mt-1.5 text-sm text-balance text-muted-foreground">
        When a guest writes to the WhatsApp number, the chat opens here and the
        agent starts on it.
      </p>
      {simulatorReachable && (
        // A link styled as a button: it navigates, so it is announced as one.
        <Link
          href="/simulator"
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "mt-5")}
        >
          <Send data-icon="inline-start" aria-hidden />
          Send a test message
        </Link>
      )}
    </div>
  );
}

/**
 * The shell with nothing to show in it.
 *
 * Only the chat card, not the three panes: an empty nav beside an empty
 * context panel reads as a broken screen. The card keeps the inset it has
 * when there are conversations, so the page does not jump when one arrives.
 */
function WorkspaceNotice({ children }: { children: ReactNode }) {
  return (
    <div className="h-full bg-background p-5">
      <div className="flex h-full items-center justify-center rounded-md border border-border bg-card px-6 py-10">
        {children}
      </div>
    </div>
  );
}

/**
 * The dashboard.
 *
 * Every conversation on screen is one the store has recorded; there is no
 * seeded stand-in behind them, so until the first poll answers there is
 * nothing to draw. The two empty cases are kept apart deliberately — saying
 * "no conversations" while the first request is still in flight would be a
 * lie, and an empty inbox is not a slow one.
 *
 * `skeleton` is the prerendered shell for the first of those, passed in from
 * the page so it stays a server component. It is what the static HTML
 * contains, so it is also the first thing painted, before this component has
 * hydrated or asked the gateway anything.
 */
export function Workspace({ skeleton }: { skeleton: ReactNode }) {
  const live = useLiveConversations();

  if (live === null) return <>{skeleton}</>;

  // Mirrors `isSimulatorEnabled()` rather than calling it: that reads
  // WHATSAPP_MODE, which is server-only, so the mode has to come off the
  // payload.
  const simulatorReachable =
    process.env.NODE_ENV !== "production" || live.mode === "mock";

  if (live.conversations.length === 0) {
    return (
      <WorkspaceNotice>
        <EmptyInbox simulatorReachable={simulatorReachable} />
      </WorkspaceNotice>
    );
  }

  return (
    <WorkspaceView
      conversations={live.conversations}
      simulatorReachable={simulatorReachable}
    />
  );
}

interface WorkspaceViewProps {
  /** Never empty — `Workspace` handles that case before mounting this. */
  conversations: Conversation[];
  /** Whether `/simulator` exists, for the empty state after a last delete. */
  simulatorReachable: boolean;
}

/**
 * The three-pane shell.
 *
 * Both side panes drag to resize and collapse out of the way — ⌘B for the
 * conversation list, ⌘J for the context panel — and which ones are open
 * survives a reload. Resizing is handled by react-resizable-panels through
 * the shadcn `Resizable` wrappers.
 */
function WorkspaceView({
  conversations,
  simulatorReachable,
}: WorkspaceViewProps) {
  // The store returns most recently active first, so that is what the
  // dashboard opens on.
  const [selectedId, setSelectedId] = useState(conversations[0].id);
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
  // Held locally as well as on the server so a click lands immediately; the
  // poll two seconds later brings back the server's answer either way.
  const [modes, setModes] = useState<Record<string, ConversationMode>>({});

  // Which close suggestion each conversation has already been answered with,
  // keyed by its timestamp. Without this the card sits there for a poll after
  // the click, and a second click closes a case the operator did not mean to
  // close twice. Keyed by `at` so a later suggestion asks again.
  const [answeredClose, setAnsweredClose] = useState<Record<string, string>>(
    {},
  );

  // What an approval produced: the line the agent sent the guest, and the work
  // it is now carrying out. Local until the agent runtime owns this.
  const [outcomes, setOutcomes] = useState<
    Record<string, { messages: Message[]; actions: ActiveAction[] }>
  >({});

  // Optimistically hidden conversations while a DELETE request is in flight
  // (or seeded conversations removed locally).
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());
  const [pendingDelete, setPendingDelete] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState(false);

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
  const merged = useMemo(
    () =>
      conversations
        .filter((conversation) => !deletedIds.has(conversation.id))
        .map((conversation) => {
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
            closeSuggestion:
              conversation.closeSuggestion &&
              answeredClose[conversation.id] !== conversation.closeSuggestion.at
                ? conversation.closeSuggestion
                : undefined,
          };
        }),
    [conversations, deletedIds, outcomes, decisions, modes, answeredClose],
  );

  const selected = useMemo<Conversation | undefined>(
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

  /**
   * Tell the server about a case-level move: who answers it, or that it is
   * over.
   *
   * Resolves to whether the server took it. A conversation the store has
   * dropped since the last poll gets a 404, which the callers treat as a
   * refusal rather than assuming the move landed.
   */
  const postCase = useCallback(
    (conversation: Conversation, body: Record<string, unknown>) => {
      return fetch("/api/case", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: conversation.id, ...body }),
      })
        .then((response) => response.ok)
        .catch((cause) => {
          console.error("[dashboard] updating the case failed", cause);
          return false;
        });
    },
    [],
  );

  /**
   * Hand a conversation to a person, or give it back to the agent.
   *
   * This has to reach the server. The agent answers inbound messages in a
   * webhook that never sees the browser, so a mode kept only here would let
   * it carry on replying underneath an operator who had taken over.
   */
  const changeMode = useCallback(
    (conversation: Conversation, mode: ConversationMode) => {
      setModes((current) => ({ ...current, [conversation.id]: mode }));
      void postCase(conversation, { mode });
    },
    [postCase],
  );

  /** Take the open suggestion off the screen, whatever the answer was. */
  const answerClose = useCallback((conversation: Conversation) => {
    const at = conversation.closeSuggestion?.at;
    if (!at) return;
    setAnsweredClose((current) => ({ ...current, [conversation.id]: at }));
  }, []);

  /**
   * "Close ticket": the case is over and the agent has the guest back.
   *
   * The server can still refuse — something may have opened between the agent
   * asking and the operator clicking — and if it does the question goes back
   * up rather than leaving somebody believing they closed a live case.
   */
  const closeCase = useCallback(() => {
    const conversation = selected;
    if (!conversation) return;
    // Restored if the close is refused. Not assumed to be manual: the
    // returning-guest question is asked in auto mode too.
    const modeBefore = conversation.mode;
    answerClose(conversation);
    setModes((current) => ({ ...current, [conversation.id]: "auto" }));
    void postCase(conversation, { close: true, mode: "auto" }).then((ok) => {
      if (ok) return;
      setAnsweredClose((current) => {
        const next = { ...current };
        delete next[conversation.id];
        return next;
      });
      setModes((current) => ({ ...current, [conversation.id]: modeBefore }));
    });
  }, [selected, answerClose, postCase]);

  /** "Hand back to agent": not finished, but the agent can carry it. */
  const handBackToAgent = useCallback(() => {
    const conversation = selected;
    if (!conversation) return;
    answerClose(conversation);
    changeMode(conversation, "auto");
  }, [selected, answerClose, changeMode]);

  /**
   * The row menu's close and reopen.
   *
   * Separate from the card's `closeCase`, which acts on whatever thread is
   * open; these take the conversation they were invoked on, so an operator
   * can tidy a list without visiting every case in it.
   */
  const closeTicket = useCallback(
    (conversation: Conversation) => {
      answerClose(conversation);
      setModes((current) => ({ ...current, [conversation.id]: "auto" }));
      void postCase(conversation, { close: true, mode: "auto" });
    },
    [answerClose, postCase],
  );

  const reopenTicket = useCallback(
    (conversation: Conversation) => {
      void postCase(conversation, { reopen: true });
    },
    [postCase],
  );

  /** "I've got it": the handover card goes, the conversation stays manual. */
  const acknowledgeHandover = useCallback(() => {
    if (!selected) return;
    void postCase(selected, { acknowledgeHandover: true });
  }, [selected, postCase]);

  /** "Not yet": not finished, and it stays with the operator. */
  const dismissClose = useCallback(() => {
    const conversation = selected;
    if (!conversation) return;
    answerClose(conversation);
    void postCase(conversation, { dismissClose: true });
  }, [selected, answerClose, postCase]);

  const confirmDeleteChat = useCallback(async () => {
    const target = pendingDelete;
    if (!target) return;
    setDeleting(true);

    setDeletedIds((current) => new Set(current).add(target.id));
    setPendingDelete(null);

    if (!target.waId) {
      setDeleting(false);
      return;
    }

    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(target.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok && response.status !== 404) {
        throw new Error(`HTTP ${response.status}`);
      }
      setModes((current) => {
        if (!(target.id in current)) return current;
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setOutcomes((current) => {
        if (!(target.id in current)) return current;
        const next = { ...current };
        delete next[target.id];
        return next;
      });
      setAnsweredClose((current) => {
        if (!(target.id in current)) return current;
        const next = { ...current };
        delete next[target.id];
        return next;
      });
    } catch (cause) {
      console.error("[dashboard] deleting the chat failed", cause);
      setDeletedIds((current) => {
        const next = new Set(current);
        next.delete(target.id);
        return next;
      });
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete]);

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
   * responsive, then the gateway call catches up — and its answer settles
   * whether the bubble reads as sent or failed.
   */
  const sendMessage = useCallback(
    (body: string) => {
      const conversation = selected;
      if (!conversation) return;
      const sentAt = localTimestamp();
      const messageId = `operator-${sentAt}-${body.length}`;

      // Writing to the guest yourself is the handover. Leaving the agent on
      // auto would have the two of them answering over each other.
      if (conversation.mode === "auto") changeMode(conversation, "manual");

      const message: Message = {
        id: messageId,
        kind: "text",
        author: "operator",
        body,
        sentAt,
        status: "sending",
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
    [selected, changeMode, setMessageStatus],
  );

  return (
    <>
      <ResizablePanelGroup
        orientation="horizontal"
        className="h-full bg-background"
      >
        {navOpen && (
          <>
            <ResizablePanel defaultSize="19%" minSize="14%" maxSize="30%">
              <ConversationNav
                conversations={merged}
                selectedId={selected?.id}
                onSelect={setSelectedId}
                onCloseTicket={closeTicket}
                onReopenTicket={reopenTicket}
                onModeChange={changeMode}
                onDeleteChat={setPendingDelete}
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
            {selected ? (
              <ChatPanel
                conversation={selected}
                onApprove={(id) => decideApproval(id, "approved")}
                onDecline={(id) => decideApproval(id, "declined")}
                onSend={sendMessage}
                onModeChange={(mode) => changeMode(selected, mode)}
                onCloseCase={closeCase}
                onHandBack={handBackToAgent}
                onDismissClose={dismissClose}
                onAcknowledgeHandover={acknowledgeHandover}
                onDeleteChat={() => setPendingDelete(selected)}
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
            ) : (
              <div className="relative flex h-full flex-col items-center justify-center rounded-md border border-border bg-card px-6 text-center">
                <div className="absolute inset-x-0 top-0 flex items-center px-6 pt-4">
                  <PaneToggle
                    side="left"
                    open={navOpen}
                    onToggle={toggleNav}
                    className="-ml-1"
                  />
                  <div className="ml-auto">
                    <PaneToggle
                      side="right"
                      open={contextOpen}
                      onToggle={toggleContext}
                      className="-mr-1"
                    />
                  </div>
                </div>
                <EmptyInbox simulatorReachable={simulatorReachable} />
              </div>
            )}
          </div>
        </ResizablePanel>

        {contextOpen && (
          <>
            <ResizableHandle className="bg-transparent transition-colors hover:bg-border" />
            <ResizablePanel defaultSize="24%" minSize="18%" maxSize="36%">
              {selected ? (
                <ContextPanel
                  conversation={selected}
                  onCompleteAction={completeAction}
                  onTakeOverAction={takeOverAction}
                />
              ) : null}
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !deleting) setPendingDelete(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete chat?</DialogTitle>
            <DialogDescription>
              This permanently deletes{" "}
              <span className="font-medium text-foreground">
                {pendingDelete?.title}
              </span>
              , including its messages and case history. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" disabled={deleting} />}>
              Cancel
            </DialogClose>
            <Button
              variant="destructive"
              disabled={deleting}
              onClick={() => void confirmDeleteChat()}
            >
              Delete chat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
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
