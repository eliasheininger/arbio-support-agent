# Human in the loop

> Partially planned. The approval model below is the design the dashboard is
> being built against.

## Why

An AI agent that can book a plumber can also book the wrong plumber, at the
wrong address, at a cost nobody approved. The agent's usefulness comes from
acting; its safety comes from where it must stop.

## The gate

Every agent tool is classified:

- **auto** — reversible, free, and internal. Reading a booking, writing a
  note, opening a ticket.
- **gated** — costs money, dispatches a person, touches security, or makes a
  promise to a tenant.

A gated call does not execute. It creates an **ApprovalRequest**:

```ts
type ApprovalRequest = {
  id: string
  conversationId: string
  ticketId: string | null
  action: string              // e.g. "request_vendor"
  args: Record<string, unknown>
  rationale: string           // the agent's reasoning, in plain language
  status: "pending" | "approved" | "rejected" | "expired"
  decidedBy: string | null
  decidedAt: Date | null
  note: string | null
}
```

## The operator's view

An approval card shows, without the operator having to dig:

- the proposed action and its arguments, in readable form
  ("Dispatch **Müller Sanitär** to *Rosenthaler Str. 12, Apt. 4* — blocked
  kitchen sink — est. €120"),
- why the agent proposed it,
- the relevant stretch of conversation,
- the property and booking.

And offers four moves:

| Action | Effect |
| --- | --- |
| **Approve** | The tool executes; the agent continues and informs the tenant |
| **Edit & approve** | Operator adjusts the arguments, then it executes |
| **Reject** | With a reason, which goes back to the agent as context |
| **Take over** | The operator writes to the tenant directly |

## While waiting

The agent does not go silent and does not over-promise. It tells the tenant it
is arranging something and will confirm — then confirms only once an action is
actually approved and executed.

## Handover

Takeover is a conversation state, not an exit. The operator's messages are
part of the same transcript; when they hand back, the agent has read
everything that was said in the meantime.

The state is **per conversation and held on the server** (`AgentState.mode`),
not in the dashboard. The agent answers inbound messages in a webhook the
browser never touches, so a mode the server cannot see is a mode the agent
cannot obey.

While a conversation is `manual`, the agent still runs a full turn on every
inbound message — it reads, looks things up, and may still propose a gated
action, because a proposal is a question for a human either way. What it may
not do is **speak** or **close**:

| | `auto` | `manual` |
| --- | --- | --- |
| Reply to the guest | sends | drafts, then stops |
| Gated tool | creates an ApprovalRequest | unchanged |
| `close_case` | closes the case | asks, via `CloseSuggestion` |

Closing is gated in manual mode for the same reason sending is: a person is
answering the guest, and ending their case under them is consequential. The
agent's judgement is still recorded — it is what raises the "Is this
conversation done?" card above the composer — but an operator answers it.

## Learned playbooks

A playbook the agent drafts from a finished case is gated like an action. It
becomes an instruction for every later guest, and the case it comes from was
partly written by one. The operator sees the proposed text, what it replaces,
the operator messages and decisions it is based on, and warnings about anything
that reads like a promise, a payment, a code or a skipped approval.

A decision is recorded on the cases the draft came from, and the draft keeps
the text it replaced.

## Audit

Every decision records who made it and when. The transcript of a conversation
— messages, tool calls, approvals, handovers — is complete and immutable.
