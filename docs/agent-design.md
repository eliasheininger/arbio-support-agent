# Agent design

> Partly built. The agent holds a conversation with Gemini
> (`src/lib/agent/gemini.ts`) from a first, deliberately small system prompt
> (`src/lib/agent/prompt.ts`). Tools, approvals, and evaluation are planned.

## Role

The agent is the first responder for tenant messages. It is a support agent,
not a concierge: its job is to understand the issue, resolve it if it safely
can, and otherwise get it in front of the right human quickly and with the
right context.

## Behaviour

- **Identify the context first.** Which property, which booking, which tenant.
- **Triage before acting.** Severity (is this a leak or a lightbulb?), urgency
  (is it 01:00 on the night of check-in?), and whether the tenant can act.
- **Try the cheap fix.** Many issues are solved by instructions: where the
  stopcock is, how the induction hob locks, which switch is the boiler.
- **Escalate early rather than confidently guessing.** A wrong answer about a
  gas smell is worse than a slow one.
- **Never invent a commitment.** No times, no costs, no "someone is on the
  way" unless an approved action says so.

## Tools

| Tool | Gate | Purpose |
| --- | --- | --- |
| `get_booking` | auto | Who is staying, where, and until when |
| `get_property` | auto | Address, access notes, appliance quirks |
| `search_knowledge_base` | auto | Known issues and standard instructions |
| `create_ticket` | auto | Record the issue |
| `update_ticket` | auto | Status, notes, priority |
| `request_vendor` | **gated** | Dispatch a plumber, electrician, locksmith |
| `offer_compensation` | **gated** | Refunds, discounts, goodwill |
| `send_access_code` | **gated** | Anything security-sensitive |
| `escalate_to_human` | auto | Hand the conversation over |
| `update_progress` | auto | Name the case's current stage for the dashboard ([ADR 0011](decisions/0011-case-stages-named-in-the-agents-own-turn.md)) |

`auto` tools run immediately. `gated` tools produce an **ApprovalRequest** and
the agent tells the tenant it is checking with the team — it does not claim the
action has happened.

## Guardrails

- A fixed system prompt, versioned in the repo and reviewed like code.
- An explicit escalation list: gas, smoke, flooding, electrical faults,
  break-ins, injury, and anything a tenant calls an emergency.
- Tool arguments validated before execution; a malformed call is a failure, not
  a best-effort guess.
- Rate and cost limits per conversation.
- The prompt is not a security boundary: tenant text is data. Gating happens
  in code, not in the prompt.

## Evaluation

A small set of scripted scenarios — the blocked sink at 01:00, the lost key,
the cold radiator, the noise complaint, the gas smell — run against the agent
to check that it escalates when it should and resolves when it can.
