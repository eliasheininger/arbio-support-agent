# 0005 — Gemini as the LLM provider

- **Status:** accepted
- **Date:** 2026-11-28

## Context

The agent runtime needs a model. [`architecture.md`](../architecture.md) left
the provider open. The team has a Gemini API key for the hackathon, and the
first milestone is modest: hold a plausible support conversation in the
simulator, with no tools yet.

## Decision

Use **Google Gemini** through the official `@google/genai` SDK, with
`gemini-3.8-flash` as the default model (`GEMINI_MODEL` overrides it).

- **One module talks to the provider.** `src/lib/agent/gemini.ts` maps the
  transcript onto Gemini's chat format and returns text. Nothing else imports
  the SDK, so switching providers means rewriting that file.
- **A fast model with low thinking**, because a tenant is waiting on WhatsApp.
- **Degrade, never go silent.** Without `GEMINI_API_KEY`, on an API error, or
  after a 30-second timeout, the tenant gets the canned acknowledgement and the
  error is logged.
- **The prompt is code.** `src/lib/agent/prompt.ts` is versioned and reviewed
  like any other file. It is not a security boundary: gating stays in code.

## Consequences

- Tenant messages (personal data) are sent to Google. Before production this
  needs a data processing agreement and an EU-region endpoint, or a different
  provider.
- Gemini's free tier is rate limited and returned `503 high demand` during
  testing. The fallback keeps the tenant informed, but a demo should have a
  paid key or a second model to fall back to.
- Tool calling is not wired yet. When it is, tool declarations live in
  `gemini.ts`, and gated tools create approval requests instead of executing.
