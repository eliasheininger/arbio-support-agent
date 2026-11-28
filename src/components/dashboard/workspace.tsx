"use client";

import { PanelLeft, PanelRight } from "lucide-react";
import { cn } from "cn";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ChatPanel } from "@/components/dashboard/chat-panel";
import { ContextPanel } from "@/components/dashboard/context-panel";
import { ConversationNav } from "@/components/dashboard/conversation-nav";
import type {
  ApprovalRequest,
  Conversation,
  ConversationMode,
} from "@/lib/domain/types";

const PANES_STORAGE_KEY = "arbio:dashboard:panes";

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
  const panes = useSyncExternalStore(
    subscribeToPanes,
    readPanes,
    serverPanes,
  );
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
  const [decisions, setDecisions] = useState<Record<string, ApprovalStatus>>({});

  // Mode is per conversation: taking one off the agent leaves the others alone.
  const [modes, setModes] = useState<Record<string, ConversationMode>>({});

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

  const selected = useMemo(() => {
    const match = conversations.find((c) => c.id === selectedId);
    const base = match ?? conversations[0];
    const status = decisions[base.approval?.id ?? ""];
    return {
      ...base,
      mode: modes[base.id] ?? base.mode,
      approval:
        base.approval && status
          ? { ...base.approval, status }
          : base.approval,
    };
  }, [conversations, selectedId, decisions, modes]);

  const decide = useCallback((id: string, status: ApprovalStatus) => {
    setDecisions((current) => ({ ...current, [id]: status }));
  }, []);

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      className="h-full bg-background"
    >
      {navOpen && (
        <>
          <ResizablePanel defaultSize="19%" minSize="14%" maxSize="30%">
            <ConversationNav
              conversations={conversations}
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
            onApprove={(id) => decide(id, "approved")}
            onDecline={(id) => decide(id, "declined")}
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
