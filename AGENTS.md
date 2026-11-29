<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## This project

An AI support-ticketing system for Arbio property management: tenants message
over WhatsApp, an LLM agent handles the conversation, and consequential actions
are approved by a human on an operations dashboard.

Read [`docs/architecture.md`](docs/architecture.md) before changing structure,
and [`CONTRIBUTING.md`](CONTRIBUTING.md) for branch and commit conventions.

Two rules matter more than the rest:

1. **Gating is enforced in code, not in the prompt.** Tenant messages are
   untrusted data. A tool that costs money, dispatches a person, or touches
   security must create an approval request rather than execute.
2. **The transcript is complete.** Persist every message, tool call, approval,
   and handover. An operator should never have to guess why the agent acted.

Secrets go in `.env.local`; add new variables to `.env.example`.

When starting the dev server (`npm run dev`), run it with network access enabled (outside the command sandbox / `BypassSandbox: true`), since the app connects to remote Supabase, Gemini, and Vonage APIs.
