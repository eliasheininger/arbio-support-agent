# Arbio Support Agent

An AI support-ticketing system for **Arbio** property management.

Guests and tenants message over **WhatsApp**. An AI agent handles the
conversation — triaging the issue, answering what it can, and opening a
ticket when it can't. Anything with real-world consequences (dispatching a
plumber, approving a cost, promising a refund) is routed to a **human in the
loop**, who reviews and approves it from an operations dashboard.

> Built during a hackathon. See [`docs/roadmap.md`](docs/roadmap.md) for what
> exists today versus what is planned.

---

## The problem

A guest checks in at 01:00 and the sink in the apartment is blocked. There is
no one at a desk. Today that means a missed message, an angry review, and a
maintenance job that starts eight hours later than it should.

## The shape of the solution

```
   Tenant                  Agent                 Operations
  (WhatsApp)          (LLM + tools)              (Dashboard)
      │                     │                        │
      │ "the sink is        │                        │
      │  blocked"           │                        │
      ├────────────────────►│                        │
      │                     │ triage, ask for a      │
      │◄────────────────────┤ photo, try the fix     │
      │                     │                        │
      │ "still blocked"     │                        │
      ├────────────────────►│                        │
      │                     │ needs a plumber ──────►│ approval request
      │                     │                        │   ├─ approve
      │                     │◄───────────────────────┤   └─ reject / edit
      │ "a plumber is       │                        │
      │  booked for 09:00"  │                        │
      │◄────────────────────┤                        │
```

Two halves, one system:

1. **The conversational half** — WhatsApp webhook, message pipeline, and an
   LLM agent with tools (look up the booking, check the property, open a
   ticket, request a vendor).
2. **The oversight half** — a dashboard that shows every conversation as it
   happens, the agent's reasoning and tool calls, and a queue of actions
   waiting for a human decision.

The agent is never silently autonomous. Actions are classified as *safe to
execute* or *requires approval*, and the second kind always stops and waits.

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | [Next.js 16](https://nextjs.org) (App Router) |
| Language | TypeScript |
| Styling | [Tailwind CSS v4](https://tailwindcss.com) |
| Linting | ESLint (`eslint-config-next`) |
| Database | [Supabase](https://supabase.com) (Postgres 17), schema in [`supabase/`](supabase) |
| Runtime | Node.js 20+ |

The WhatsApp gateway uses Meta's Cloud API. The LLM provider is still an open
decision. Decisions are recorded in [`docs/decisions/`](docs/decisions) as they
are made.

---

## Getting started

Requirements: **Node.js 20 or newer** and npm.

```bash
git clone https://github.com/eliasheininger/arbio-support-agent.git
cd arbio-support-agent
npm install
npm run dev
```

The app runs at [http://localhost:3000](http://localhost:3000).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server (Turbopack, hot reload) |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | Lint with ESLint |
| `npm run whatsapp:setup` | Connect a WhatsApp number, see [`docs/whatsapp-integration.md`](docs/whatsapp-integration.md) |
| `npm run db:*` | Database commands, see [`supabase/README.md`](supabase/README.md) |

### Environment variables

None are required yet. Once the WhatsApp and LLM integrations land, copy
`.env.example` to `.env.local` and fill it in. Secrets never go in the repo.

---

## Project structure

```
src/
  app/              # Next.js App Router — routes, layouts, API handlers
    layout.tsx
    page.tsx
    globals.css     # Tailwind entry point + design tokens
public/             # Static assets
supabase/           # Database: config, migrations, seed
docs/               # Architecture, integration notes, decision records
```

As the system grows, the intended layout is:

```
src/
  app/
    (dashboard)/    # Operator-facing UI: conversations, tickets, approvals
    api/
      whatsapp/     # Inbound webhook + outbound send
  lib/
    agent/          # Prompt, tool definitions, run loop
    domain/         # Tickets, properties, bookings, approvals
    db/             # Schema and queries
```

---

## Documentation

| Document | Contents |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | How the pieces fit together, and why |
| [`docs/agent-design.md`](docs/agent-design.md) | The agent's role, tools, and guardrails |
| [`docs/whatsapp-integration.md`](docs/whatsapp-integration.md) | Inbound/outbound message flow |
| [`docs/human-in-the-loop.md`](docs/human-in-the-loop.md) | What needs approval, and how it works |
| [`docs/roadmap.md`](docs/roadmap.md) | Scope, milestones, and current status |
| [`docs/decisions/`](docs/decisions) | Architecture decision records (ADRs) |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Branching, commits, and review |

---

## Status

Early. The repository currently holds a clean Next.js + Tailwind baseline and
the documentation that frames the work. Follow the commit history — it is kept
readable on purpose.

## License

[MIT](LICENSE)
