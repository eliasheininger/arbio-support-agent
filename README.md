# Arbio Support Agent

An AI support-ticketing and human-in-the-loop operations system for **Arbio** property management, built for the **Big Berlin Hack 2026** (*Arbio Track: "From Guest Problem to Fixed"*).

Guests and tenants message over **WhatsApp** (text, photos, and voice notes). A **Gemini** agent handles first-line support — looking up the booking, walking unit/building/property inheritance, loading the right Arbio playbook on demand, checking smart locks, scheduled jobs, availability, ops emails, and live web info. Anything with real-world consequences (dispatching a technician, approving compensation, releasing door/Wi-Fi codes, moving an apartment, changing a booking, or contacting an owner) is **gated in code** and routed to a human operator on a live three-pane operations dashboard.

---

## The problem

A guest checks in late on a cold Saturday and the boiler shows `F.28` — or the smart lock battery dies at 23:46 while they stand in the staircase. Today that means a human reading an entire thread, hunting through PMS records, emails, and PDFs, manually checking cleaning schedules and availability, and chasing vendors across channels.

## The shape of the solution

```
   Tenant                  Agent                     Operations
  (WhatsApp)        (Gemini + 20 tools)             (Dashboard)
      │                     │                            │
      │ "boiler shows F.28" │                            │
      │  + photo / voice    │                            │
      ├────────────────────►│                            │
      │                     │ find_booking, load_playbook│
      │                     │ get_apartment, ops_emails  │
      │                     │ search_web (Tavily)        │
      │◄────────────────────┤ triage + safe workaround   │
      │                     │                            │
      │ "still cold"        │                            │
      ├────────────────────►│                            │
      │                     │ dispatch_vendor (gated) ──►│ approval card
      │                     │                            │   ├─ approve (call / email)
      │                     │◄───────────────────────────┤   └─ decline / take over
      │ "We are arranging a │                            │
      │  heating engineer"  │                            │
      │◄────────────────────┤                            │
```

Two halves, one system:

1. **The conversational & multimodal half** — WhatsApp webhooks (Meta Cloud API + Vonage Messages API + local signed-webhook `/simulator`), Gradium voice-note transcription, HEIC-safe photo storage with Gemini vision, and a 20-tool agent runtime with on-demand Arbio playbooks.
2. **The oversight half** — a three-pane operator dashboard showing every conversation live, real-time tool activity steps, pending approval cards, split human (`Needs you`) vs. agent (`Tasks`) follow-up work, manual handover mode, and guarded case closure.

### Non-negotiable engineering rules

1. **Gating is enforced in code, not in the prompt.** Tenant messages are untrusted data. Allow-listed queries leave Wi-Fi passwords, door codes, key box codes, and vendor phone numbers/emails out of LLM context (`src/lib/arbio/queries.ts`), and every free-text field goes through one redactor, because colleagues write codes into notes (`src/lib/arbio/redact.ts`). Tools are scoped to the guest's authorized unit (`authorizedUnitId`), knowledge search enforces `aiEligible === true && status === "published"`, and gated tools stop the turn to create an approval card.
2. **The transcript is complete.** Every message, photo, voice transcription, tool call, approval decision, external event, and handover is persisted and visible on the dashboard.
3. **A case is done only when fixed and confirmed.** `close_case` refuses to close while any approval is pending or any approved action is still in progress.

---

## What's built

### Agent tools (20 total)

* **Read-only (`auto`):** `find_booking`, `load_playbook` (12 prose playbooks from `HOW_WE_WORK.md`), `get_apartment` (unit → building → property → city inheritance), `get_building`, `search_knowledge` (`aiEligible`-filtered + scope-aware), `search_ops_emails` (notices about the guest's own house only; quotes, owner mail and complaints stay with operators), `search_web` (Tavily live search for error codes, ISP outages, nearby places), `check_availability` (extension check + replacement units ordered per `HOW_WE_WORK.md §10`), `get_scheduled_work`, `get_lock_status`, `find_team_or_vendor` (contact values redacted from LLM, surfaced on operator cards).
* **Internal / reversible (`auto`):** `raise_job` (simulated job log), `escalate_to_human` (immediately flips server-side `mode = "manual"` so the agent cannot reply over an operator), `close_case` (blocked if work is still open; proposes close in manual mode).
* **Consequential (`approval` — gated in code):** `dispatch_vendor` (phone → operator `Needs you` task with `tel:` link; email → agent task with `Take over` escape hatch), `offer_compensation` (configurable `COMPENSATION_AUTO_LIMIT_EUR`, defaults to `0`), `request_access_code` (approving sends the door code, key box code, or Wi-Fi password confirmed for that stay, and opens an operator task when there is none), `offer_move`, `change_booking` (auto-confirms `early_checkin` only on the arrival day, when the departure cleaning is finished and no repair is planned), `contact_owner`.

### Tech stack & sponsor integrations

| Layer | Choice |
| --- | --- |
| Framework | [Next.js 16](https://nextjs.org) (App Router, React 19) |
| Language & Styling | TypeScript, [Tailwind CSS v4](https://tailwindcss.com), shadcn/ui |
| LLM & Vision | **Google Gemini** (`@google/genai`, `gemini-4-neon` default) |
| Voice Transcription | **Gradium** ASR (`audio/ogg`, `audio/opus`, `audio/wav` with session queue) |
| Live Web Search | **Tavily** Search API (appliance error codes, ISP outages, nearby places) |
| WhatsApp Transport | **Meta Cloud API**, **Vonage Messages API**, or local mock + `/simulator` |
| Database & Storage | **Supabase** (Postgres 17 for messages & case state, Storage for chat photos) |
| Operator Auth | Fail-closed Basic / Bearer auth proxy (`src/proxy.ts`) |

---

## Getting started

Requirements: **Node.js 20+** and npm.

```bash
git clone https://github.com/eliasheininger/arbio-support-agent.git
cd arbio-support-agent
npm install
cp .env.example .env.local
npm run dev
```

* Operations dashboard: [http://localhost:3000](http://localhost:3000)
* Interactive WhatsApp simulator (sends signed payloads through the real webhook): [http://localhost:3000/simulator](http://localhost:3000/simulator)

### Environment variables

Copy `.env.example` to `.env.local`. The app degrades gracefully when optional keys are unset:

* `GEMINI_API_KEY` (and optional `GEMINI_MODEL`) — enables the LLM agent (falls back to a safe canned acknowledgement without it).
* `DATABASE_URL` / `SUPABASE_*` — enables Postgres persistence and photo storage (falls back to in-memory store locally).
* `GRADIUM_API_KEY` — enables WhatsApp voice-note transcription.
* `TAVILY_API_KEY` — enables live `search_web` tool.
* `WHATSAPP_*` / `VONAGE_*` — connects a live WhatsApp number (defaults to local mock mode for `/simulator`).
* `DASHBOARD_PASSWORD` — required in production (`NODE_ENV=production`) to protect the dashboard and API routes. Operators type it on `/login`; scripts send it as `Authorization: Bearer <password>`.
* `COMPENSATION_AUTO_LIMIT_EUR` — optional euro threshold for auto-approved compensation (default `0`, meaning all compensation requires human approval).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server (Turbopack) |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | Lint with ESLint |
| `npm test` | Run the security, gating and dataset-rule tests (`tests/`); CI runs them too |
| `npm run whatsapp:setup` | Connect a Meta Cloud API WhatsApp number |
| `npm run vonage:setup` | Connect a Vonage Messages API WhatsApp number |
| `npm run db:*` | Supabase database commands (`supabase/README.md`) |

---

## Project structure

```
src/
  app/
    page.tsx              # Three-pane operator dashboard
    simulator/            # Interactive WhatsApp phone simulator + raw payload inspector
    api/
      whatsapp/           # Meta & Vonage inbound webhooks + outbound send
      approvals/          # Approve / decline gated proposals (executes access-code release)
      actions/            # Complete human tasks or take over agent tasks
      case/               # Manual/auto mode switch, close/reopen, handover ack
      events/             # External vendor / device / repair event ingestion
      conversations/      # Live transcript + photo proxy
  components/dashboard/   # Workspace, chat panel, approval/handover/close cards, context panel
  lib/
    agent/                # Prompt, Gemini client, tool loop, 20-tool registry, case state
    arbio/                # Vendored Arbio BBH 2026 dataset loader + allow-listed queries
    conversations/        # Postgres + in-memory conversation store
    search/               # Tavily web search client
    speech/               # Gradium ASR client
    storage/              # Supabase chat image storage + HEIC conversion
    whatsapp/             # Swappable Meta / Vonage / mock transports + signature verification
  proxy.ts                # Operator auth gate (excludes signed webhooks)
data/
  arbio/                  # Snapshot dataset (Sat 28 Nov 2026 10:00 Europe/Berlin)
  playbooks/              # 12 Arbio operational playbooks from HOW_WE_WORK.md
docs/                     # Architecture, agent design, HITL model, and 8 ADRs
supabase/                 # Postgres migrations and seed data
```

## Documentation

| Document | Contents |
| --- | --- |
| [`docs/architecture.md`](docs/architecture.md) | System overview, components, and principles |
| [`docs/agent-design.md`](docs/agent-design.md) | Agent role, tools, playbooks, and guardrails |
| [`docs/whatsapp-integration.md`](docs/whatsapp-integration.md) | Inbound/outbound message flow |
| [`docs/human-in-the-loop.md`](docs/human-in-the-loop.md) | Approval model and operator handover |
| [`docs/roadmap.md`](docs/roadmap.md) | Completed milestones, demo path, and honest seams |
| [`docs/decisions/`](docs/decisions) | Architecture decision records (ADRs 0001–0008) |

## License

[MIT](LICENSE)
