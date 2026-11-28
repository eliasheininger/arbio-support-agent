-- Login role for the app's own server-side code (Next.js route handlers, the
-- agent service). It connects through the Supavisor pooler with DATABASE_URL,
-- as user "arbio_app.<project-ref>".
--
-- Why a separate role: Supabase does not let SQL change the built-in
-- "postgres" role's password, and the app should not run as that role anyway.
--
-- BYPASSRLS matches the service role: RLS is on everywhere with no policies,
-- so only server-side code reaches the tables (ADR 0004).
--
-- The password is set out of band and is never part of a migration.
--
-- The version in this file name (20261128165618) is the version recorded in
-- the remote project's migration history. Keep them equal, or
-- `supabase db push` will try to apply this file a second time.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'arbio_app') then
    create role arbio_app with login bypassrls;
  end if;
end
$$;

grant usage on schema public to arbio_app;
grant select, insert, update, delete on all tables in schema public to arbio_app;
grant usage, select on all sequences in schema public to arbio_app;

-- Tables and sequences that later migrations create (they run as postgres).
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to arbio_app;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to arbio_app;
