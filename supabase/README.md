# Supabase

Everything needed to recreate the database from scratch lives in this folder.
The migrations are the source of truth: a fresh project with these files
applied in order has exactly the schema of production.

| Path | What it is |
| --- | --- |
| `config.toml` | Supabase CLI config (local stack, Postgres 17 like the remote project) |
| `migrations/` | Schema changes, applied in file-name order. Never edit one that is already applied |
| `seed.sql` | Local test data, run after the migrations by `db:reset`. Never pushed to the remote project |

Generated TypeScript types are in [`src/lib/db/database.types.ts`](../src/lib/db/database.types.ts).

## Remote project

| | |
| --- | --- |
| Name | `arbio-complaints` |
| Project ref | `xolysyiouxnrsxmhcose` |
| Region | `eu-central-1` (Frankfurt) |
| API URL | `https://xolysyiouxnrsxmhcose.supabase.co` |

## Commands

The CLI is a pinned dev dependency (`supabase` in `package.json`), so everyone
runs the same version. Local commands need Docker.

| Command | What it does |
| --- | --- |
| `npm run db:start` | Start the local Supabase stack |
| `npm run db:reset` | Drop the local database, apply all migrations, run `seed.sql` |
| `npm run db:new <name>` | Create an empty migration file with a timestamp |
| `npm run db:types` | Regenerate `src/lib/db/database.types.ts` from the local database |
| `npm run db:push` | Apply pending migrations to the linked remote project |
| `npm run db:stop` | Stop the local stack |

## Changing the schema

1. `npm run db:new add_something` and write the SQL in the new file.
2. `npm run db:reset` to check it applies on a clean database.
3. `npm run db:types` and commit the migration together with the types.
4. After review, apply it to the remote project:

   ```bash
   npx supabase login                                   # once per machine
   npx supabase link --project-ref xolysyiouxnrsxmhcose # once per clone, asks for the DB password
   npm run db:push
   ```

Schema changes made in the dashboard or through the Supabase MCP must end up
as a file here too. Use `npx supabase db diff -f <name>` to capture dashboard
changes. A migration applied through the MCP gets its own version number: name
the file with exactly that version (`npx supabase migration list` shows it),
or `db:push` will try to apply it again.

## Case state

`case_state` holds everything about a ticket that is not a message: whether it
is open or closed, whether the agent or a person is answering it, which
milestones have passed, and what the agent has proposed or handed over. One
row per conversation, keyed by the same `conversation_id` as `complaints`.

`mode` and `closed_at` are columns because the dashboard buckets on them; the
rest travels as `jsonb`, read and written whole by one process.

Until `20261128231530_case_state.sql` is applied, the app keeps that state in
memory and logs a warning on start-up — every ticket silently returns to
"open, agent mode" whenever the server restarts. The code degrades on purpose,
so it can ship before the migration lands.

## Security

Row-level security is enabled on every table in `public`. A table without
policies is only reachable with the secret (service-role) key, which stays on
the server. Add a policy in a migration before any client reads a table with
the publishable key.

The `complaints` table doubles as the message log: the conversation store
writes one row per WhatsApp message (inbound and outbound), grouped by
`conversation_id`, with the classification columns left null until extraction
fills them in. `category is not null` selects the actual complaints.

Photos tenants send go into the private Storage bucket `chat-images` (20 MiB
per file; JPEG, PNG, WebP, HEIC). There are no policies on it, so uploads and
downloads need the secret key, and the app sends it from the server only
(`SUPABASE_URL` and `SUPABASE_SECRET_KEY`). An object is named
`<conversation_id>/<message id>.<ext>`, and the message's row records it in
`media -> 'stored'`. To look at one, open the bucket in the dashboard, or create
a signed URL.

Server code that talks Postgres directly uses `DATABASE_URL` (format in
[`.env.example`](../.env.example)). It connects as `arbio_app`, a login role
that bypasses RLS like the service role and can read and write the tables in
`public`. It goes through the session pooler, because the direct `db.*` host
is IPv6-only. The role's password is not in git. Get it from whoever set it,
or set a new one with `alter role arbio_app with password '...'`, which breaks
every `.env` that holds the old one. You can't do that for `postgres`:
Supabase blocks SQL changes to its built-in roles, so that password can only
be reset in the dashboard.
