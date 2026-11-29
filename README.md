# Arbio Support Agent

AI first-line support for **Arbio** property management. Guests message on
**WhatsApp** — text, photos and voice notes. A **Gemini** agent triages the
issue, looks it up across the PMS, and answers. Anything that costs money,
sends a person out, or touches security **stops and waits for a human** on a
live operations dashboard.

Built for the **Big Berlin Hack 2026** — *Arbio Track: "From Guest Problem to
Fixed"*.

---

## Try it

**WhatsApp: +1 415 738 6102**

Message it like a guest would — a boiler showing an error, a keypad that will
not open, a late check-out. Photos and voice notes work too.

When the agent asks who you are, say you are **Tom Hartley**, booking number
**5182418608**.

> Running on Vonage's WhatsApp sandbox, which only answers phones that have
> joined it — ask us for the join code.

---

## The problem

A guest checks in late on a cold Saturday and the boiler shows `F.28` — or the
smart lock battery dies at 23:46 while they stand in the staircase.

Today that means a human reading an entire thread, hunting through PMS records,
emails and PDFs, checking cleaning schedules and availability by hand, and
chasing vendors across channels.

## How it works

```
   Tenant                  Agent                     Operations
  (WhatsApp)        (Gemini + 23 tools)             (Dashboard)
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

---

## Key decisions at a glance

Every choice below is recorded as an [architecture decision
record](docs/decisions). This table is the short version; the reasoning
follows.

| Area | What we chose | Why this one |
| --- | --- | --- |
| **Channel** | [**WhatsApp**, Meta Cloud API *direct*](docs/decisions/0003-whatsapp-cloud-api-with-a-swappable-transport.md) | It is where guests already are. No wrapper: no margin on Meta's pricing, no second vendor in front of our only channel |
| **Local development** | [A simulator that signs real payloads](docs/decisions/0003-whatsapp-cloud-api-with-a-swappable-transport.md) | Drives the production webhook end to end. There is no test-only path into the store |
| **Demo fallback** | [**Vonage** Messages API as a second transport](docs/decisions/0007-vonage-as-a-second-whatsapp-provider.md) | Meta locked our business account mid-build. One `WHATSAPP_MODE` and we could still demo |
| **Framework** | [**Next.js 16**, App Router](docs/decisions/0002-nextjs-app-router-and-tailwind.md) | Webhook and dashboard in one deployable. No API service to keep in sync |
| **LLM** | [**Google Gemini**, `@google/genai`](docs/decisions/0005-gemini-as-the-llm-provider.md) | One module imports the SDK, so switching providers is one file. Never goes silent on failure |
| **Voice notes** | [**Gradium** ASR](docs/decisions/0006-gradium-for-voice-messages.md) | Reads Ogg/Opus, exactly what WhatsApp records — no conversion step in the hot path |
| **Live facts** | [**Tavily** search, read-only](docs/decisions/0008-tavily-for-web-search.md) | Error codes and outages are not in any PMS. Research cannot bypass an approval |
| **Database** | [**Supabase** Postgres 17, EU region](docs/decisions/0004-supabase-postgres.md) | Schema as migrations in git; enums let the database check the LLM's output |
| **Safety** | **Gating enforced in code, never in the prompt** | A guest can argue with a prompt. They cannot argue with a `switch` statement |
| **Case progress** | [Stages named in the agent's own turn](docs/decisions/0011-case-stages-named-in-the-agents-own-turn.md) | No second model call per message for something the agent already knows |

---

## Why we chose what we chose

### WhatsApp, and Meta's Cloud API without a wrapper

Guests do not install an app to report a broken boiler. WhatsApp is the channel
they already use, so it is the whole product surface — which is exactly why we
went to Meta directly instead of through Twilio or 360dialog.

A wrapper charges a margin over Meta's own per-conversation pricing and puts a
second vendor between us and our only channel. Its main attraction is an easier
sandbox, and we removed that advantage ourselves: the **simulator at
`/simulator`** builds a genuine Cloud API payload, signs it with HMAC-SHA256
exactly as Meta does, and POSTs it to the real webhook. Signature verification,
parsing, normalisation, idempotency, persistence and the agent hand-off all run
unchanged.

The payoff is that going live is configuration, not a rewrite — four
environment variables and a tunnel — because the production code path is the
one we develop against every day.

Meta's wire types are kept separate from our domain types, with
`normalize.ts` as the only bridge, so a Graph API change touches one file.

### Vonage, because shipping beat waiting

Meta locked the business account mid-build: messages arrived, every reply
failed with `131031`. Unlocking it needs business verification, which takes up
to 14 working days.

Rather than demo against a mock, we added Vonage's Messages API as a third
transport. It has its own webhook, signature scheme and normaliser; from
`receive.ts` onward the agent and dashboard cannot tell the providers apart.
Meta remains the choice for production — Vonage is what could answer a real
phone *that week*.

We require Vonage's `payload_hash` even though Vonage calls it optional:
without it, a captured token authenticates any body.

### Gemini, behind exactly one module

The agent needs a model that is fast, because a guest is waiting on WhatsApp,
and cheap to replace, because provider choice at a hackathon is a guess.

So `src/lib/agent/gemini.ts` is the only file that imports the SDK. Tools are
declared in a provider-neutral registry with plain JSON Schema and converted at
that boundary, which is what lets them be unit-tested and pointed at another
model.

It **degrades rather than goes silent**: with no API key, on an error, or after
a 30-second timeout, the guest gets a canned acknowledgement that promises
nothing, and the reason is logged where an operator can see it.

### Supabase, with the schema in git

Every change is a SQL migration in `supabase/migrations/`, applied with the
pinned CLI. The files in the repository are the source of truth, not the
dashboard.

Complaint categories are a Postgres enum, so the **database** checks the LLM's
output rather than trusting the prompt to. Row-level security is on everywhere
with no policies, so only server-side code reaches the tables. The project runs
in `eu-central-1`, because the data concerns guests in Germany and Austria.

### Gradium for voice, Tavily for the live web

Gradium reads Ogg/Opus natively — what WhatsApp actually records — so nothing
is transcoded on the way in. The transcript becomes the message, labelled as
automatic so neither the agent nor an operator mistakes it for the guest's
exact words. A transcription that fails flags the conversation for a human,
because nobody knows what was said and it may be urgent.

Tavily covers what no PMS holds: a Vaillant `F.28` fault, a live ISP outage in
the postal code, the nearest *Notdienstapotheke* at the weekend. It is a
read-only `auto` tool by design — finding a locksmith is research; **sending**
one still goes through an approval.

---

## The three rules the code enforces

These are the product, not conventions. See [`AGENTS.md`](AGENTS.md).

### 1. Gating is enforced in code, not in the prompt

Tenant messages are untrusted data. The gate is a property of each tool,
declared in `src/lib/agent/tools/types.ts`, and the turn loop returns the
moment a gated tool is reached — it never executes. Concretely:

* Allow-listed queries keep Wi-Fi passwords, door codes, key box codes and
  vendor contacts out of the model's context entirely
  (`src/lib/arbio/queries.ts`). Secrets have their own functions, reachable
  only after a human approves.
* Every free-text field passes one redactor (`src/lib/arbio/redact.ts`),
  because colleagues do write "key box in the bike room, code 1937" into notes
  marked fit for automated replies.
* Tools are scoped to the guest's own unit (`authorizedUnitId`), and knowledge
  search returns only `aiEligible && published` articles.
* `escalate_to_human` flips the conversation to manual **in code**. Saying a
  human is in charge does not make it so.

### 2. The transcript is complete

Every message, photo, voice transcription, tool call, approval decision,
external event and handover is persisted and visible. An operator should never
have to guess why the agent acted.

### 3. A case is done only when fixed and confirmed

`close_case` refuses while any approval is pending or any approved action is
still in progress. A booked plumber is not a repaired sink.

---

## What's built

### The agent: 23 tools, 17 auto and 6 gated

**Reading (`auto`)** — `find_booking`, `verify_booking` (binds a booking when
the guest writes from an unknown number), `load_playbook` (12 Arbio playbooks,
loaded on demand), `get_apartment` (unit → building → property → city
inheritance), `get_building`, `search_knowledge`, `search_ops_emails` (notices
about the guest's own house only), `search_web`, `check_availability`,
`get_scheduled_work`, `get_lock_status`, `find_team_or_vendor`.

**Internal and reversible (`auto`)** — `raise_job`, `withdraw_request`,
`escalate_to_human`, `close_case`, `update_progress`.

**Consequential (`approval`, gated in code)** — `dispatch_vendor`,
`offer_compensation` (threshold `COMPENSATION_AUTO_LIMIT_EUR`, default `0`, so
every euro reaches a person), `request_access_code`, `offer_move`,
`change_booking`, `contact_owner`.

### The dashboard

Three panes: every conversation live, the agent's stages with the tool calls
made inside each, pending approval cards, human (`Needs you`) and agent
(`Tasks`) work split by who can actually do it, manual handover, and guarded
case closure.

### Verification

`npm test` runs 219 tests covering the security invariants, the gating and
handover rules, dataset compliance, redaction and case progress. CI runs lint,
tests and build on every pull request.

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
* WhatsApp simulator, sending signed payloads through the real webhook:
  [http://localhost:3000/simulator](http://localhost:3000/simulator)

**It runs with an empty `.env.local`.** Every integration degrades rather than
crashing, which is a deliberate consequence of the decisions above:

| Variable | Unlocks | Without it |
| --- | --- | --- |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | The LLM agent | A canned acknowledgement that promises nothing |
| `DATABASE_URL`, `SUPABASE_*` | Postgres persistence and photo storage | In-memory store, lost on restart |
| `GRADIUM_API_KEY` | Voice-note transcription | Voice notes are flagged for an operator |
| `TAVILY_API_KEY` | Live `search_web` | The tool reports itself as unconfigured |
| `WHATSAPP_*` / `VONAGE_*` | A live WhatsApp number | Mock transport plus `/simulator` |
| `DASHBOARD_PASSWORD` | Operator auth — typed on `/login`, or sent as `Authorization: Bearer` by scripts (**required** in production) | Open in dev; fails closed in production |
| `COMPENSATION_AUTO_LIMIT_EUR` | Auto-approved compensation below the limit | `0` — everything goes to a human |

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the dev server (Turbopack) |
| `npm run build` | Production build |
| `npm start` | Serve the production build |
| `npm run lint` | Lint with ESLint |
| `npm test` | Security, gating and dataset-rule tests |
| `npm run whatsapp:setup` | Connect a Meta Cloud API WhatsApp number |
| `npm run vonage:setup` | Connect a Vonage Messages API WhatsApp number |
| `npm run db:*` | Supabase database commands (`supabase/README.md`) |

---

## Tech stack

| Layer | Choice |
| --- | --- |
| Framework | [Next.js 16](https://nextjs.org) (App Router, React 19) |
| Language & styling | TypeScript, [Tailwind CSS v4](https://tailwindcss.com), shadcn/ui |
| LLM & vision | **Google Gemini** (`@google/genai`, `gemini-4-neon` default) |
| Voice transcription | **Gradium** ASR (Ogg/Opus/WAV) |
| Live web search | **Tavily** Search API |
| WhatsApp transport | **Meta Cloud API**, **Vonage Messages API**, or mock + `/simulator` |
| Database & storage | **Supabase** (Postgres 17, Storage for chat photos) |
| Operator auth | Fail-closed session proxy (`src/proxy.ts`) — `/login` for people, Bearer for scripts |

## Project structure

```
src/
  app/
    page.tsx              # Three-pane operator dashboard
    login/                # Operator sign-in
    simulator/            # WhatsApp phone simulator + raw payload inspector
    api/
      whatsapp/           # Meta & Vonage inbound webhooks + outbound send
      approvals/          # Approve / decline gated proposals
      actions/            # Complete human tasks or take over agent tasks
      case/               # Manual/auto mode, close/reopen, handover ack
      events/             # External vendor / device / repair events
      conversations/      # Live transcript + photo proxy
  components/dashboard/   # Workspace, chat, approval/handover/close cards
  lib/
    agent/                # Prompt, Gemini client, tool loop, registry, case state
    auth/                 # Operator session
    arbio/                # Dataset loader + allow-listed queries + redaction
    conversations/        # Postgres + in-memory conversation store
    search/ speech/ storage/
    whatsapp/             # Swappable transports + signature verification
  proxy.ts                # Operator auth gate (excludes signed webhooks)
data/
  arbio/                  # Snapshot dataset (Sat 28 Nov 2026 10:00 Europe/Berlin)
  playbooks/              # 12 Arbio operational playbooks
supabase/                 # Postgres migrations and seed data
```

## Documentation

| Document | Contents |
| --- | --- |
| [`docs/decisions/`](docs/decisions) | Architecture decision records — the *why* behind the stack |
| [`docs/architecture.md`](docs/architecture.md) | System overview, components, and principles |
| [`docs/agent-design.md`](docs/agent-design.md) | Agent role, tools, playbooks, and guardrails |
| [`docs/whatsapp-integration.md`](docs/whatsapp-integration.md) | Inbound/outbound message flow |
| [`docs/human-in-the-loop.md`](docs/human-in-the-loop.md) | Approval model and operator handover |
| [`docs/roadmap.md`](docs/roadmap.md) | Milestones, demo path, and honest seams |

## License

[MIT](LICENSE)
