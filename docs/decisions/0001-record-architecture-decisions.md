# 0001 — Record architecture decisions

- **Status:** accepted
- **Date:** 2026-11-28

## Context

This project is built fast, by more than one person, with several open
technical questions (database, LLM provider, WhatsApp provider). Decisions made
at speed are the ones most likely to be forgotten and then silently reversed.

## Decision

Record each significant architectural decision as a numbered Markdown file in
`docs/decisions/`. A record is added when a choice closes off alternatives —
not for routine implementation detail.

Records are immutable. Superseding a decision means writing a new record and
marking the old one `superseded by NNNN`.

## Consequences

- The reasoning behind the stack is readable from the repository alone.
- Reopening a settled question costs a new record, which is a useful friction.
- A small amount of discipline is required during a fast build.
