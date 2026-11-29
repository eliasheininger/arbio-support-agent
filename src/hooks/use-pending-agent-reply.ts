"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * How long a guest's message may sit unanswered before the dots give up.
 *
 * A turn is not a single model call: the agent looks up the booking, loads a
 * playbook, checks the flat and the locks, and may search the web before it
 * writes a word. Turns on the dashboard took 12 to 37 seconds end to end, so
 * a short timeout would hide the dots in the middle of a reply that is
 * coming. But a reply does not always come — `AGENT_AUTOREPLY=off` silences
 * the agent, and a failed send is logged rather than retried — and dots that
 * never stop would promise one that is not on its way. Ninety seconds is
 * comfortably past a slow turn and still short of a promise.
 */
export const PENDING_REPLY_TIMEOUT_MS = 90_000;

/**
 * Whether the agent still owes a reply to the message sent at `since`.
 *
 * True from the moment the guest's message lands until either the reply
 * arrives — `since` then clears, because the newest message is no longer the
 * guest's — or `PENDING_REPLY_TIMEOUT_MS` passes without one. The caller
 * decides what counts as owed and passes `undefined` when nothing is.
 *
 * `since` is a timestamp from the dashboard's transcript: local wall time with
 * no offset, which `Date` reads as local, the same way it was written.
 *
 * Read through `useSyncExternalStore` because the answer depends on the clock,
 * which is not React state: the snapshot reads it, and the subscription wakes
 * React once, exactly when the deadline lapses. An effect setting state on a
 * timer would be a render behind, and would flash the dots for a frame on a
 * conversation whose last message is hours old. The server snapshot is always
 * false, so the markup cannot disagree across hydration.
 */
export function usePendingAgentReply(since: string | undefined): boolean {
  const sentAt = since ? new Date(since).getTime() : Number.NaN;
  const deadline = Number.isNaN(sentAt)
    ? null
    : sentAt + PENDING_REPLY_TIMEOUT_MS;

  const subscribe = useCallback(
    (onDeadline: () => void) => {
      if (deadline === null) return () => {};
      const remaining = deadline - Date.now();
      // Already lapsed: history, not a message anyone is answering now.
      if (remaining <= 0) return () => {};
      const timer = window.setTimeout(onDeadline, remaining);
      return () => window.clearTimeout(timer);
    },
    [deadline],
  );

  const getSnapshot = useCallback(
    () => deadline !== null && Date.now() < deadline,
    [deadline],
  );

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
