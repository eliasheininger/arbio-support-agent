-- Complaints extracted by an LLM from incoming guest threads.
-- One conversation can produce several complaint rows (one per issue).
--
-- The version in this file name (20261128145937) is the version recorded in
-- the remote project's migration history. Keep them equal, or
-- `supabase db push` will try to apply this file a second time.

create type public.complaint_category as enum (
  'building_damage',
  'hygiene_cleanliness',
  'equipment_damage',
  'internet',
  'building_access',
  'booking',
  'neighbor_complaint',
  'lost_items',
  'other'
);

comment on type public.complaint_category is
  'building_damage = Building Damaged; hygiene_cleanliness = Hygiene and Cleanliness; equipment_damage = Equipment Damage; internet = Internet; building_access = Building Access; booking = Booking related Complaints; neighbor_complaint = Complaints by Neighbors; lost_items = Lost items by Guest; other = Other Complaints';

create table public.complaints (
  id                      uuid primary key default gen_random_uuid(),

  -- links into the Arbio data (text ids, as in the source systems)
  conversation_id         text not null,
  source_message_ids      text[] not null default '{}',
  reservation_id          text,
  unit_id                 text,

  -- classification
  category                public.complaint_category not null,
  subcategory             text,
  requires_human          boolean,
  summary                 text,
  guest_language          text,

  -- full LLM output, for re-processing and debugging
  extraction              jsonb not null default '{}'::jsonb,
  extraction_model        text,

  reported_at             timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

comment on column public.complaints.subcategory is 'Free text, e.g. "unit boiler F.28", "bed bugs".';
comment on column public.complaints.requires_human is 'null = not decided yet';

create index complaints_conversation_id_idx on public.complaints (conversation_id);
create index complaints_reservation_id_idx  on public.complaints (reservation_id);
create index complaints_category_idx        on public.complaints (category);
create index complaints_requires_human_idx  on public.complaints (requires_human) where requires_human;

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger complaints_set_updated_at
  before update on public.complaints
  for each row execute function public.set_updated_at();

-- Supabase exposes public tables via the API. With RLS on and no policies,
-- only the service role (backend / extraction pipeline) can read or write.
alter table public.complaints enable row level security;
