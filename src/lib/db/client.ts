/**
 * The Postgres connection, for server code only.
 *
 * Connects with DATABASE_URL — the Supabase session pooler as the arbio_app
 * role (see supabase/README.md). Unset means no database: the conversation
 * store falls back to memory, so the simulator still runs with no setup.
 */

import postgres from "postgres";

export function databaseUrl(): string | undefined {
  const url = process.env.DATABASE_URL?.trim();
  return url ? url : undefined;
}

/** The local Supabase stack, which is the only database a dev reset may wipe. */
export function isLocalDatabase(url: string = databaseUrl() ?? ""): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch {
    return false;
  }
}

/**
 * Pinned to globalThis so hot reloads in `next dev` reuse the pool instead of
 * opening a new one each time, which would exhaust the pooler's connections.
 */
const GLOBAL_KEY = Symbol.for("arbio.db.client");

type GlobalWithClient = typeof globalThis & { [GLOBAL_KEY]?: postgres.Sql };

export function db(): postgres.Sql {
  const scope = globalThis as GlobalWithClient;
  if (!scope[GLOBAL_KEY]) {
    const url = databaseUrl();
    if (!url) throw new Error("DATABASE_URL is not set");
    scope[GLOBAL_KEY] = postgres(url, {
      // The session pooler gives each client a real backend connection, and
      // the project's pool is small. A handful is plenty for one Next process.
      max: 5,
      idle_timeout: 20,
      connect_timeout: 10,
      // Supabase accepts TLS on the pooler; the local stack does not offer it.
      ssl: isLocalDatabase(url) ? false : "require",
    });
  }
  return scope[GLOBAL_KEY];
}
