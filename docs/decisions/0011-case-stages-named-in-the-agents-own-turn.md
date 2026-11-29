# 0011 — Case stages, named in the agent's own turn

- **Status:** accepted
- **Date:** 2026-11-29

## Context

The dashboard's right panel showed a fixed six-box checklist — Investigate,
Contact Tenant, Dispatch Vendor, Confirm Repair, Follow Up, Close — ticked from
`progress` flags. It read the same for a lockout as for a leak, and two of its
boxes hung on flags nothing set: a leak that was fixed, confirmed by the guest
and closed still showed "Confirm Repair" as not started. #21 replaced it with
the raw list of tool calls, which is honest but long; on a three-turn case the
same lookups filled the panel before anything that mattered.

What an operator wants at a glance is the stage the case is at, in words that
fit the case — "Arranging a plumber", not "Step 3 of 6".

## Decision

The agent names the stage itself, with an `auto` tool, `update_progress`,
called during its normal turn. Naming a new stage checks off the last. The
dashboard shows the stages, each holding the tool calls made during it, folded.

We considered a **separate model call** after every turn that classifies the
case's stage. Rejected: it doubles the model calls per message for something
the agent already knows, it can disagree with what the agent just did, and
"the stage changed" is rare enough that a second opinion on every message is
mostly spent confirming nothing happened. To keep it inside the one call, the
turn loop ends the turn when a stage update arrives together with the reply,
instead of asking the model again to acknowledge it.

Rules held in code, not the prompt:

- **Closing is not nameable.** "Closed" is added only by `closeCase`, after its
  check that no approval or action is still open — whether the agent or an
  operator closed. Titles containing closing words are refused, so a stage
  cannot claim the case is finished without that check running.
- **Titles are display only, and treated as untrusted.** The agent writes them
  after reading the guest, so they are flattened to one line and capped at
  60 characters. Nothing reads a title to decide anything.
- **One open stage at a time.**

A conversation can hold several issues. A close ends one; the next stage the
agent names on a closed case starts the next, reopens the case and gives the
panel a clean list. Earlier issues' stages stay stored — the transcript is
complete — and are not shown. An operator's *reopen* is treated as the same
issue, since it usually means the close was premature.

## Consequences

- No extra model call or latency per message. The cost is that the agent can
  forget to call the tool; the stage then stays where it was, which is the
  right answer on most turns, and the prompt asks for it on the first turn.
- A stage update sent on its own, with no reply, still costs one more round of
  the loop. The prompt asks the agent to send it with other calls or its reply.
- A case on which the agent never names a stage shows its plain list of tool
  calls, as before, until it closes and ends on "Closed".
- The `progress` flags stay. Nothing on the dashboard reads them any more.
