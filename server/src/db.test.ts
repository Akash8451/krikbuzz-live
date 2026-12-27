import fs from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_MIGRATION_PATH, resolvePoolConfig, runMigrations } from "./db.js";

describe("db cloud config & migrations", () => {
  it("disables SSL for localhost and loopback URLs", () => {
    expect(resolvePoolConfig("postgres://krikbuzz:pass@localhost:5434/krikbuzz").ssl).toBe(false);
    expect(resolvePoolConfig("postgres://krikbuzz:pass@127.0.0.1:5432/krikbuzz").ssl).toBe(false);
    expect(resolvePoolConfig("postgres://krikbuzz:pass@[::1]:5432/krikbuzz").ssl).toBe(false);
  });

  it("enables SSL (rejectUnauthorized: false) for remote hosts unless sslmode=disable", () => {
    const neon = resolvePoolConfig(
      "postgres://user:pass@ep-cool-host.neon.tech/neondb?sslmode=require",
    );
    expect(neon.ssl).toEqual({ rejectUnauthorized: false });
    expect(neon.connectionString).not.toContain("sslmode=");

    const supabase = resolvePoolConfig("postgresql://user:pass@db.example.supabase.co:5432/postgres");
    expect(supabase.ssl).toEqual({ rejectUnauthorized: false });

    const disabled = resolvePoolConfig(
      "postgres://user:pass@internal-pg.railway.internal:5432/railway?sslmode=disable",
    );
    expect(disabled.ssl).toBe(false);
  });

  it("falls back cleanly when databaseUrl is unparseable", () => {
    expect(resolvePoolConfig("not-a-valid-url")).toEqual({ connectionString: "not-a-valid-url" });
  });

  it("runMigrations reads 001_init.sql and executes it idempotently", async () => {
    const expectedSql = await fs.readFile(DEFAULT_MIGRATION_PATH, "utf8");
    const query = vi.fn().mockResolvedValue({ rows: [] });
    await runMigrations({ query });
    await runMigrations({ query });

    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(1, expectedSql);
    expect(query).toHaveBeenNthCalledWith(2, expectedSql);
    expect(expectedSql).toContain("CREATE TABLE IF NOT EXISTS matches");
  });
});
