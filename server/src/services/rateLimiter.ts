import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
  retryAfterMs: number;
}

export interface RateLimiter {
  consume(key: string): Promise<RateLimitResult>;
}

export interface SlidingWindowOptions {
  limit: number;
  windowMs: number;
  keyPrefix?: string;
  now?: () => number;
}

// Atomic Redis sliding-window sorted-set script: prunes expired hits, checks limit, records hit only if allowed.
const SLIDING_WINDOW_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryMs = window
  if #oldest >= 2 then
    retryMs = math.max(1, (tonumber(oldest[2]) + window) - now)
  end
  return {0, count, retryMs}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return {1, count + 1, 0}
`;

export function createInMemoryRateLimiter(options: SlidingWindowOptions): RateLimiter {
  const { limit, windowMs, keyPrefix = "rl:", now = () => Date.now() } = options;
  const buckets = new Map<string, number[]>();

  return {
    async consume(key: string): Promise<RateLimitResult> {
      const fullKey = `${keyPrefix}${key}`;
      const currentMs = now();
      const cutoff = currentMs - windowMs;
      const existing = buckets.get(fullKey) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= limit) {
        const retryAfterMs = Math.max(1, active[0] + windowMs - currentMs);
        buckets.set(fullKey, active);
        return {
          allowed: false,
          count: active.length,
          limit,
          retryAfterMs,
        };
      }

      active.push(currentMs);
      buckets.set(fullKey, active);
      return {
        allowed: true,
        count: active.length,
        limit,
        retryAfterMs: 0,
      };
    },
  };
}

export function createRedisRateLimiter(
  redis: Pick<Redis, "eval">,
  options: SlidingWindowOptions & { fallback?: RateLimiter },
): RateLimiter {
  const { limit, windowMs, keyPrefix = "chat:rl:", now = () => Date.now(), fallback } = options;

  return {
    async consume(key: string): Promise<RateLimitResult> {
      const fullKey = `${keyPrefix}${key}`;
      const currentMs = now();
      const member = `${currentMs}-${randomUUID()}`;

      try {
        const result = (await redis.eval(
          SLIDING_WINDOW_LUA,
          1,
          fullKey,
          String(currentMs),
          String(windowMs),
          String(limit),
          member,
        )) as [number, number, number];

        return {
          allowed: Number(result[0]) === 1,
          count: Number(result[1]),
          limit,
          retryAfterMs: Number(result[2]),
        };
      } catch (err) {
        if (fallback) {
          console.warn(
            "[krikbuzz-rate-limiter] Redis error, using in-memory fallback:",
            err instanceof Error ? err.message : err,
          );
          return fallback.consume(key);
        }
        throw err;
      }
    },
  };
}
