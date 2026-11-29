"use client";

import { BookOpen, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { PlaybookSuggestion } from "@/lib/domain/types";

/** Far slower than the transcript: a suggestion waits for a quiet moment. */
const POLL_MS = 15_000;

const KIND_LABEL: Record<PlaybookSuggestion["kind"], string> = {
  new: "New playbook",
  addition: "Notes on a built-in playbook",
  update: "Replaces the current version",
};

function useSuggestions() {
  const [drafts, setDrafts] = useState<PlaybookSuggestion[]>([]);
  const lastPayload = useRef("");

  const refresh = useCallback(async () => {
    try {
      const response = await fetch("/api/playbooks?view=drafts");
      if (!response.ok) return undefined;
      const text = await response.text();
      const next = (JSON.parse(text) as { drafts: PlaybookSuggestion[] })
        .drafts;
      if (text !== lastPayload.current) {
        lastPayload.current = text;
        setDrafts(next);
      }
      return next;
    } catch (cause) {
      // The next tick retries; the dashboard keeps what it last had.
      console.error("[dashboard] playbook suggestions unavailable", cause);
      return undefined;
    }
  }, []);

  useEffect(() => {
    // Through a timer, so the first load is not a state update in the effect.
    const first = setTimeout(() => void refresh(), 0);
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [refresh]);

  return { drafts, refresh };
}

/**
 * What the agent has learned and would like to keep.
 *
 * Absent until there is something to review: learning happens quietly, and
 * the one thing that must not happen quietly is a suggestion going live.
 */
export function PlaybookSuggestions() {
  const { drafts, refresh } = useSuggestions();
  // The one being read, held apart from the list: a poll that reorders or
  // replaces a suggestion must not change what the buttons act on.
  const [reviewing, setReviewing] = useState<PlaybookSuggestion>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function show(draft: PlaybookSuggestion) {
    setError(undefined);
    setReviewing(draft);
    setOpen(true);
  }

  async function decide(decision: "approved" | "rejected") {
    if (!reviewing) return;
    setBusy(true);
    setError(undefined);
    try {
      const response = await fetch("/api/playbooks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ draftId: reviewing.id, decision }),
      });
      const latest = await refresh();
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setError(body.error ?? "That did not work. Try again.");
        return;
      }
      // Straight on to the next one, oldest first.
      const next = latest?.find((draft) => draft.id !== reviewing.id);
      if (next) show(next);
      else setOpen(false);
    } catch (cause) {
      console.error("[dashboard] deciding the suggestion failed", cause);
      setError("The server could not be reached. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const draft = reviewing;

  return (
    <>
      {drafts.length > 0 && (
        <div className="shrink-0 pr-3 pb-5 pl-[21px]">
          <button
            type="button"
            onClick={() => show(drafts[0])}
            className="flex h-[41px] w-full items-center gap-2 rounded-md px-2 text-left text-sm text-label transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <BookOpen aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">Playbook suggestions</span>
            <span className="ml-auto tabular-nums">{drafts.length}</span>
          </button>
        </div>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        {draft && (
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{draft.label}</DialogTitle>
              <DialogDescription>
                {KIND_LABEL[draft.kind]}. The agent follows it for every guest
                once you approve it.
              </DialogDescription>
            </DialogHeader>

            <div className="flex max-h-[60vh] flex-col gap-4 overflow-y-auto pr-3">
              {draft.warnings.length > 0 && (
                <ul className="flex flex-col gap-1.5 rounded-md border border-border p-3">
                  {draft.warnings.map((warning) => (
                    <li key={warning} className="flex gap-2 text-sm">
                      <TriangleAlert
                        aria-hidden
                        className="mt-0.5 size-4 shrink-0 text-attention"
                      />
                      {warning}
                    </li>
                  ))}
                </ul>
              )}

              <Section title="Why">{draft.rationale}</Section>
              <Section title="Used when">{draft.when}</Section>
              {/* Plain text on purpose. It was written by a model from what a
                  guest typed, so it is read here and never rendered. */}
              <Section title="Playbook">
                <Text>{draft.content}</Text>
              </Section>
              <Section title="Based on">
                <ul className="flex flex-col gap-1.5">
                  {draft.evidence.map((quote) => (
                    <li key={quote} className="border-l-2 border-border pl-3">
                      {quote}
                    </li>
                  ))}
                </ul>
              </Section>
              {draft.currentContent && (
                <Section title="Current version, which this replaces">
                  <Text>{draft.currentContent}</Text>
                </Section>
              )}
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void decide("rejected")}
              >
                Reject
              </Button>
              <Button disabled={busy} onClick={() => void decide("approved")}>
                Approve playbook
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="text-sm">
      <h3 className="mb-1 font-medium">{title}</h3>
      <div className="text-muted-foreground">{children}</div>
    </section>
  );
}

function Text({ children }: { children: string }) {
  return (
    <pre className="rounded-md bg-muted p-3 font-sans text-sm whitespace-pre-wrap text-foreground">
      {children.trim()}
    </pre>
  );
}
