# 0008 — Tavily for live web search

- **Status:** accepted
- **Date:** 2026-11-29

## Context

The agent's internal tools (`get_apartment`, `search_knowledge`,
`find_team_or_vendor`, `get_scheduled_work`) cover Arbio's static operational
data, but real guest cases regularly need external facts that do not live in
the PMS:

- manufacturer troubleshooting steps and safety limits for specific appliance
  error codes (e.g. a Vaillant boiler `F.28` fault or FRITZ!Box router LEDs),
- live ISP or utility outage reports in the apartment's postal code,
- playbook-required local recommendations (nearest public parking garage when
  Arbio parking is full, nearby café during a quick clean or Wi-Fi outage,
  nearby laundromat, weekend *Notdienstapotheke*, or nearby hotel).

Without live lookup, the agent either hallucinates local places or escalates
issues that could be resolved remotely.

## Decision

Add **Tavily** as a read-only `auto` tool (`search_web`) in
`src/lib/agent/tools/registry.ts`, backed by a single client module at
`src/lib/search/tavily.ts`.

- **One module talks to the provider.** `src/lib/search/tavily.ts` calls
  `POST https://api.tavily.com/search` directly with `fetch` — no SDK
  dependency — and caps snippet length and timeout (12s) so a slow search
  never stalls a WhatsApp turn.
- **Strictly read-only (`gate: "auto"`).** Searching the web has no external
  side effects and cannot bypass human approval: finding a nearby locksmith or
  hotel is research only; dispatching a vendor or offering compensation still
  goes through the gated approval tools.
- **Internal tools first.** The tool description and playbooks instruct the
  agent to check internal tools first and never use web search for bookings,
  access codes, Wi-Fi passwords, or Arbio policies, nor delay `112`/`110`
  emergency instructions.
- **Graceful degradation.** When `TAVILY_API_KEY` is unset, `search_web`
  returns a structured `configured: false` note instead of throwing, so the
  app still runs cleanly with zero credentials.

## Consequences

- External search queries are sent to Tavily. Tool prompts avoid including
  guest PII (names, phone numbers); queries contain only appliance models,
  error codes, or public street/postal-code context.
- Adds 1–2 seconds of latency on turns where the model chooses to call
  `search_web`.
- Live search results can still be wrong or stale (e.g. opening hours); the
  agent treats them as helpful suggestions rather than guaranteed commitments.
