# 0010 — Gemini 4 Neon as the default model

- **Status:** proposed
- **Date:** 2026-11-29

Supersedes the default model named in
[ADR 0005](0005-gemini-as-the-llm-provider.md). The rest of that record, Gemini
as the provider and how it is called, stands.

## Context

ADR 0005 chose `gemini-3.8-flash` before the agent had tools. A turn now loads
a playbook, reads several views and chooses between twenty tools over up to ten
model calls. Gemini 4 Neon was reported as released on 18 November 2026.

## Decision

Make `gemini-4-neon` the default. `GEMINI_MODEL` still overrides it, so going
back to `gemini-3.8-flash` is one environment variable and no deploy of code.

## Consequences

- **Price.** Third-party listings give about $3 in / $15 out per million tokens
  for Neon against $0.75 / $3.75 for 3.8 Flash: roughly four times as much per
  turn. To be checked against Google's own pricing page.
- **Latency is not measured.** ADR 0005 wanted a fast model because a tenant is
  waiting. A single call with tools and one without were tried; a whole case
  was not.
- **Output limit.** Calls allow 1,024 output tokens. If Neon spends more of that
  thinking, a turn can end without a reply and the guest gets the canned
  acknowledgement. Worth watching in the activity log.
