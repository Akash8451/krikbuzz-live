import pg from "pg";

const { Pool } = pg;

export function createPool(databaseUrl: string): pg.Pool {
  return new Pool({
    connectionString: databaseUrl,
  });
}

export async function closePool(pool: pg.Pool): Promise<void> {
  await pool.end();
}
