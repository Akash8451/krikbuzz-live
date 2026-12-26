import { describe, expect, it, vi } from "vitest";
import { createInMemoryRateLimiter, createRedisRateLimiter } from "./rateLimiter.js";

describe("rateLimiter", () => {
  it("enforces 5 messages per 10s sliding window in memory and isolates users", async () => {
    let clock = 1_000_000;
    const limiter = createInMemoryRateLimiter({
      limit: 5,
      windowMs: 10_000,
      now: () => clock,
    });

    for (let i = 0; i < 5; i++) {
      const res = await limiter.consume("user-a");
      expect(res.allowed).toBe(true);
      expect(res.count).toBe(i + 1);
      clock += 500;
    }

    const blocked = await limiter.consume("user-a");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBeGreaterThan(0);

    // Different user has independent quota
    expect((await limiter.consume("user-b")).allowed).toBe(true);

    // After earliest message slides past 10s window, 1 slot opens
    clock = 1_010_001;
    expect((await limiter.consume("user-a")).allowed).toBe(true);
    expect((await limiter.consume("user-a")).allowed).toBe(false);
  });

  it("falls back to in-memory limiter if Redis eval throws", async () => {
    const fallback = createInMemoryRateLimiter({ limit: 5, windowMs: 10_000 });
    const brokenRedis = {
      eval: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const limiter = createRedisRateLimiter(brokenRedis, {
        limit: 5,
        windowMs: 10_000,
        fallback,
      });

      for (let i = 0; i < 5; i++) {
        expect((await limiter.consume("u1")).allowed).toBe(true);
      }
      expect((await limiter.consume("u1")).allowed).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
