# Architecture

## Overview

The system is one Next.js application with two faces: a **message pipeline**
that talks to tenants over WhatsApp, and a **dashboard** that lets Arbio
operations watch and steer it.

```
┌──────────────┐   webhook    ┌─────────────────────────────────┐
│   WhatsApp   │─────────────►│  POST /api/whatsapp/webhook     │
│   (tenant)   │◄─────────────│  outbound send                  │
└──────────────┘              └──────────────┬──────────────────┘
                                             │
                                   ┌─────────▼─────────┐
                                   │   Agent runtime   │
                                   │  prompt + tools   │
                                   └─────┬───────┬─────┘
                        safe actions     │       │   gated actions
                              ┌──────────┘       └──────────┐
                              ▼                             ▼
                      ┌───────────────┐            ┌────────────────┐
                      │   Data store  │◄───────────│  Approvals     │
                      │  conversations│            │  queue         │
                      │  tickets      │            └────────┬───────┘
                      │  properties   │                     │
                      └───────▲───────┘                     │
                              │                             │
                      ┌───────┴─────────────────────────────▼───────┐
                      │        Dashboard (App Router, RSC)          │
                      │  conversations · tickets · approvals        │
                      └─────────────────────────────────────────────┘
```

## Components

### 1. WhatsApp gateway (`src/app/api/whatsapp/`)

A webhook receives inbound messages, verifies the signature, normalises the
payload into an internal `Message`, and appends it to a conversation. Outbound
replies go back through the provider's send API. The gateway knows nothing
about the agent's reasoning — it only moves messages.

Built, against Meta's Cloud API. A mock transport and a local simulator at
`/simulator` drive the real webhook with signed payloads, so the whole path
runs without a phone number.

See [`whatsapp-integration.md`](whatsapp-integration.md).

### 2. Agent runtime (`src/lib/agent/`)

Given a conversation, the agent decides what to say and which tools to call.
Tools are the only way it touches the world: looking up a booking, loading an
Arbio playbook, checking apartment/building inheritance, searching `aiEligible`
knowledge, reading building notices from the ops mailbox, checking apartment availability,
searching the web via Tavily, raising a job, or proposing a gated action.
Every tool declares whether it is **auto** or **approval** (gated).

Built on Gemini (`gemini.ts`, `prompt.ts`, `run.ts`, `tools/registry.ts`) with
multimodal photo inspection and Gradium voice-note transcription, falling back
to a safe canned acknowledgement when the model is unavailable.

See [`agent-design.md`](agent-design.md).

### 3. Domain and data (`src/lib/conversations/`, later `src/lib/db/`)

The nouns of the system:

- **Property** — an apartment, with its address, access details, and quirks.
- **Booking** — who is staying, and when.
- **Conversation** — an ordered list of messages with one tenant.
- **Ticket** — an issue with a status, priority, and history.
- **ApprovalRequest** — a proposed action, its arguments, and its decision.

`Conversation` and `Message` live in `src/lib/conversations/`. With
`DATABASE_URL` set, the store saves every message, inbound and outbound, as a
row in Supabase's `complaints` table; all rows of one conversation share a
`conversation_id` UUID the app generates on the tenant's first message.
Without it, an in-memory store stands in and is lost on restart. Every caller
goes through the store's functions (`store.ts`) rather than touching the data.
The rest are not built yet.

### 4. Dashboard (`src/app/(dashboard)/`)

Server-rendered operator UI:

- a live list of conversations, with the agent's turns and tool calls inline,
- the ticket board,
- the approvals queue, where an operator approves, edits, or rejects a
  proposed action — and can take over the conversation entirely.

### Learning from finished cases (`src/lib/agent/learner.ts`)

When a case closes and it had no written process, or needed a person, the
learner reads it in the background and may draft a playbook. The draft waits on
the dashboard under **Playbook suggestions**; once an operator approves it,
`load_playbook` offers it from the next turn. Nothing else makes a learned
playbook live. See
[`0009`](decisions/0009-learned-playbooks-are-drafts.md).

## Principles

1. **Nothing consequential happens unreviewed.** The default for any action
   that costs money, dispatches a person, or makes a promise is: ask a human.
2. **The transcript is the source of truth.** Every message, tool call, and
   decision is persisted and visible. An operator should never have to guess
   why the agent said something.
3. **Handover is a first-class state**, not a failure. A conversation can move
   to a human and back without losing context.
4. **The boring parts stay boring.** Standard Next.js, standard Tailwind, no
   clever abstractions. The interesting complexity belongs in the agent and
   the approval model, nowhere else.

## Open questions

Tracked as decision records in [`decisions/`](decisions): Meta Cloud API
([`0003`](decisions/0003-whatsapp-cloud-api-with-a-swappable-transport.md)),
Supabase Postgres ([`0004`](decisions/0004-supabase-postgres.md)), Gemini
([`0005`](decisions/0005-gemini-as-the-llm-provider.md)), Gradium voice ASR
([`0006`](decisions/0006-gradium-for-voice-messages.md)), Vonage Messages API
([`0007`](decisions/0007-vonage-as-a-second-whatsapp-provider.md)), Tavily
web search ([`0008`](decisions/0008-tavily-for-web-search.md)), and learned
playbooks ([`0009`](decisions/0009-learned-playbooks-are-drafts.md)). Operator
authentication is implemented in `src/proxy.ts` (fail-closed in production).
