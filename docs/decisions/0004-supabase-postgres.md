# 0004 — Supabase (Postgres) as the data store

- **Status:** accepted
- **Date:** 2026-11-28

## Context

The agent turns free-text guest threads into structured complaints (category,
subcategory, whether a human must step in) and the dashboard reads them back.
We need a hosted relational database that the team can set up in minutes, with
a schema that can be recreated exactly from the repository.

## Decision

Use **Supabase** (hosted Postgres 17, project `arbio-complaints` in
`eu-central-1`).

- **Schema as code.** Every change is a SQL migration in
  `supabase/migrations/`, applied with the Supabase CLI, which is pinned as a
  dev dependency. The files in git, not the dashboard, are the source of truth.
- **Postgres enums for fixed vocabularies.** Complaint categories are an enum,
  so the LLM's output is checked by the database, not only by the prompt.
  Subcategories stay free text until we know which ones recur.
- **Row-level security on, no policies by default.** Tables are reachable only
  with the service-role key from the server, which fits "tenant messages are
  untrusted data".
- **EU region**, because the data concerns guests in Germany and Austria.

## Consequences

- Local development of the database needs Docker (`npm run db:start`).
- Adding an enum value needs a migration. That is intended: a new category is
  a product decision.
- A change made in the dashboard or through the MCP and not written back as a
  migration is lost on the next rebuild. `supabase/README.md` describes how to
  capture it.
- The dashboard will need RLS policies (or server-only reads) before it can
  query complaints with the publishable key.
