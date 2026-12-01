import { Logger } from '@nestjs/common';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import Redis from 'ioredis';

/** The part of ioredis this needs, so a spec can stand in for Redis. */
export interface EvalClient {
  eval(script: string, numKeys: number, ...args: Array<string | number>): Promise<unknown>;
}

/**
 * A fixed window per key, and a block that outlives it: when the limit is
 * passed the block key is set for blockDuration and the hit counter is made
 * to expire with it, so the caller starts clean when the block lifts (the
 * in-memory storage's behaviour). One round trip, atomic, so two instances
 * counting the same caller cannot both let the 6th request through.
 */
export const THROTTLE_SCRIPT = `
local block = redis.call('PTTL', KEYS[2])
if block > 0 then
  local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
  return {hits, redis.call('PTTL', KEYS[1]), 1, block}
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  return {hits, tonumber(ARGV[3]), 1, tonumber(ARGV[3])}
end
return {hits, redis.call('PTTL', KEYS[1]), 0, 0}
`;

/** Redis answers in milliseconds; the guard's record is in whole seconds (Retry-After). */
export function recordFromReply(reply: unknown): ThrottlerStorageRecord {
  const r = Array.isArray(reply) ? reply : [];
  const [hits, ttlMs, blocked, blockMs] = [0, 1, 2, 3].map((k) => Number(r[k]) || 0);
  return {
    totalHits: hits,
    timeToExpire: Math.max(0, Math.ceil(ttlMs / 1000)),
    isBlocked: blocked === 1,
    timeToBlockExpire: Math.max(0, Math.ceil(blockMs / 1000)),
  };
}

/**
 * Rate-limit counters shared by every API instance. Without it each instance
 * counts on its own, so two instances double every limit and a restart
 * forgets who was blocked; OTP requests are the limit that matters most.
 *
 * Fails open to per-instance counting when Redis is unreachable: a Redis
 * outage should degrade rate limiting, not take every endpoint down with a
 * 500. It says so in the log, once per outage.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly log = new Logger('Throttler');
  private readonly fallback = new ThrottlerStorageService();
  private degraded = false;

  constructor(private readonly client: EvalClient, private readonly prefix = 'suave:throttle:') {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    const base = `${this.prefix}${throttlerName}:${key}`;
    try {
      const reply = await this.client.eval(THROTTLE_SCRIPT, 2, `${base}:hits`, `${base}:block`, ttl, limit, blockDuration || ttl);
      if (this.degraded) {
        this.degraded = false;
        this.log.log('Redis is back; rate limits are shared again');
      }
      return recordFromReply(reply);
    } catch (e: any) {
      if (!this.degraded) {
        this.degraded = true;
        this.log.warn(`Redis unavailable for rate limiting (${e?.message ?? e}); counting per instance until it returns`);
      }
      return this.fallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }
  }
}

/**
 * Redis storage when REDIS_URL is set, outside tests. Jest's e2e apps keep the
 * in-memory default so a suite never needs, or leaks, a Redis connection.
 */
export function throttlerStorageFromEnv(env: Record<string, string | undefined> = process.env): ThrottlerStorage | undefined {
  if (env.NODE_ENV === 'test' || !env.REDIS_URL) return undefined;
  const client = new Redis(env.REDIS_URL, {
    // A rate-limit check must answer now or not at all: no queueing while
    // disconnected and no long retries, or every request waits on Redis.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
  });
  client.on('error', () => undefined); // reported by the storage's fallback, not as an unhandled event
  return new RedisThrottlerStorage(client);
}
