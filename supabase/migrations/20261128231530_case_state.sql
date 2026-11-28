-- Case state: everything about a ticket that is not a message.
--
-- The complaints table holds the transcript. Whether a case is open or
-- closed, who is answering it, which milestones have passed, what the agent
-- proposed and what it handed over lived only in a map on globalThis in the
-- Next process — so a restart silently reset every ticket to "Open" on Agent
-- Mode, and a deploy threw away whatever operators had decided. See the note
-- at the top of src/lib/agent/state.ts, which admitted as much.
--
-- One row per conversation. `mode` and `closed_at` are columns because they
-- are the two things the dashboard buckets and filters on; the rest of the
-- state travels as jsonb, because it is read and written whole by one
-- process and giving each approval its own table would be a schema to
-- maintain for no query anybody runs.
--
-- conversation_id is text, matching complaints.conversation_id, rather than
-- uuid — the ids come from the conversation store and the two must join.
--
-- This migration is applied by a role that can create tables (postgres).
-- arbio_app has DML only, which is why it cannot be applied by the app.

create table public.case_state (
  conversation_id text primary key,

  -- Who answers the guest: 'auto' (the agent) or 'manual' (a person).
  -- Enforced in code rather than by an enum, so adding a third mode is not
  -- a migration on a shared database.
  mode            text not null default 'auto'
    check (mode in ('auto', 'manual')),

  -- Set when the case is finished. Null means open.
  closed_at       timestamptz,

  -- approvals, actions, progress, events, close suggestion, handover,
  -- needsAttention — the AgentState shape, minus the two columns above.
  state           jsonb not null default '{}'::jsonb,

  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.case_state is
  'One row per conversation: ticket status, who is answering, and the agent''s working state. Written by the app server, read back on start-up.';
comment on column public.case_state.closed_at is 'null = the case is open';

create index case_state_mode_idx      on public.case_state (mode);
create index case_state_closed_at_idx on public.case_state (closed_at);

create trigger case_state_set_updated_at
  before update on public.case_state
  for each row execute function public.set_updated_at();

-- Same posture as complaints (ADR 0004): RLS on, no policies, so only roles
-- that bypass it — the service role and arbio_app — can reach the table.
alter table public.case_state enable row level security;

-- Default privileges already cover this for tables postgres creates, but
-- being explicit means the grant does not depend on who ran the migration.
grant select, insert, update, delete on public.case_state to arbio_app;
