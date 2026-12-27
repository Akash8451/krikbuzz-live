import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MIGRATION_PATH = path.resolve(
  __dirname,
  "../../db/migrations/001_init.sql",
);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function resolvePoolConfig(databaseUrl: string): pg.PoolConfig {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return { connectionString: databaseUrl };
  }

  const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase();
  if (sslMode === "disable") {
    return { connectionString: databaseUrl, ssl: false };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(hostname)) {
    return { connectionString: databaseUrl, ssl: false };
  }

  // Strip sslmode from the URL so pg-connection-string does not override rejectUnauthorized: false.
  parsed.searchParams.delete("sslmode");
  return {
    connectionString: parsed.toString(),
    ssl: { rejectUnauthorized: false },
  };
}

export function createPool(databaseUrl: string): pg.Pool {
  return new Pool(resolvePoolConfig(databaseUrl));
}

export async function runMigrations(
  pool: Pick<pg.Pool, "query">,
  migrationPath = DEFAULT_MIGRATION_PATH,
): Promise<void> {
  const sql = await fs.readFile(migrationPath, "utf8");
  await pool.query(sql);
}

export async function closePool(pool: pg.Pool): Promise<void> {
  await pool.end();
}
