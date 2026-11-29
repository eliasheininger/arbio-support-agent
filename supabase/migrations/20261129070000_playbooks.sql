-- Learned playbooks: processes drafted in the background from resolved cases
-- that had no written process or needed a person, then approved by an operator.
--
-- Built-in playbooks are version-controlled Markdown in data/playbooks/*.md and
-- never appear here. Two tables:
--
--   playbooks        what the agent can load right now. Operator-approved only.
--   playbook_drafts  every suggestion and what was decided about it. A draft
--                    keeps the text it replaces, so this is also the version
--                    history of the table above.
--
-- Applied by a role that can create tables (postgres); arbio_app has DML only.

create table public.playbooks (
  -- Kebab-case slug ('pet-request'), or '<built-in>.addendum'.
  id          text primary key,

  -- 'learned': a standalone playbook. 'addendum': notes on a built-in one.
  kind        text not null default 'learned'
    check (kind in ('learned', 'addendum')),

  label       text not null,

  -- Shown to the model in load_playbook's description, on every turn.
  when_to_use text not null,

  -- Markdown body, without frontmatter.
  content     text not null,

  -- sourceConversationIds, rationale.
  metadata    jsonb not null default '{}'::jsonb,

  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table public.playbooks is
  'Operator-approved playbooks learned from resolved cases. Live: the agent loads these.';

create trigger playbooks_set_updated_at
  before update on public.playbooks
  for each row execute function public.set_updated_at();

create table public.playbook_drafts (
  id                      text primary key,
  target_id               text not null,
  kind                    text not null check (kind in ('learned', 'addendum')),
  label                   text not null,
  when_to_use             text not null,
  content                 text not null,

  -- The live text this draft was written against; null when there was none.
  -- Approval is refused if the live text has moved on since.
  base_content            text,

  rationale               text not null default '',

  -- What a person actually said or decided that backs this up, quoted.
  evidence                jsonb not null default '[]'::jsonb,

  -- Things a reviewer should look at twice.
  warnings                jsonb not null default '[]'::jsonb,

  source_conversation_ids jsonb not null default '[]'::jsonb,

  status                  text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'superseded')),

  created_at              timestamptz not null default now(),
  decided_at              timestamptz
);

comment on table public.playbook_drafts is
  'Playbook suggestions written by the learner, and the operator decision on each.';

-- One open suggestion per playbook; a newer one supersedes the older.
create unique index playbook_drafts_one_pending_idx
  on public.playbook_drafts (target_id) where status = 'pending';

-- Same posture as complaints and case_state (ADR 0004): RLS on, no policies.
alter table public.playbooks enable row level security;
alter table public.playbook_drafts enable row level security;

grant select, insert, update, delete on public.playbooks to arbio_app;
grant select, insert, update, delete on public.playbook_drafts to arbio_app;
