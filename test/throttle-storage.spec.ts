import { EvalClient, RedisThrottlerStorage, THROTTLE_SCRIPT, recordFromReply, throttlerStorageFromEnv } from '../src/common/throttle/redis-throttler.storage';
import { trustProxySetting } from '../src/common/config/trust-proxy';

/**
 * A fake Redis that runs the script's logic in JS over a tiny keyspace with a
 * movable clock. It exists to check the storage's arguments and the window
 * and block arithmetic the script implements; the script itself runs only
 * against a real Redis (CI's service container), which this does not need.
 */
class FakeRedis implements EvalClient {
  now = 0;
  store = new Map<string, { v: number; exp: number }>();
  calls: Array<Array<string | number>> = [];
  fail = false;
  private live(k: string) {
    const e = this.store.get(k);
    if (!e || e.exp <= this.now) { this.store.delete(k); return undefined; }
    return e;
  }
  private pttl(k: string) { const e = this.live(k); return e ? e.exp - this.now : -2; }
  async eval(script: string, _n: number, ...args: Array<string | number>) {
    if (this.fail) throw new Error('connection refused');
    expect(script).toBe(THROTTLE_SCRIPT);
    this.calls.push(args);
    const [hitsKey, blockKey, ttl, limit, blockMs] = args as [string, string, number, number, number];
    const block = this.pttl(blockKey);
    if (block > 0) return [this.live(hitsKey)?.v ?? 0, this.pttl(hitsKey), 1, block];
    const cur = this.live(hitsKey);
    const hits = (cur?.v ?? 0) + 1;
    this.store.set(hitsKey, { v: hits, exp: cur ? cur.exp : this.now + Number(ttl) });
    if (hits > Number(limit)) {
      this.store.set(blockKey, { v: 1, exp: this.now + Number(blockMs) });
      this.store.get(hitsKey)!.exp = this.now + Number(blockMs);
      return [hits, Number(blockMs), 1, Number(blockMs)];
    }
    return [hits, this.pttl(hitsKey), 0, 0];
  }
}

describe('Redis throttler storage', () => {
  it('turns milliseconds into the whole seconds Retry-After needs', () => {
    expect(recordFromReply([3, 1500, 0, 0])).toEqual({ totalHits: 3, timeToExpire: 2, isBlocked: false, timeToBlockExpire: 0 });
    expect(recordFromReply([7, 60000, 1, 60000])).toEqual({ totalHits: 7, timeToExpire: 60, isBlocked: true, timeToBlockExpire: 60 });
    expect(recordFromReply(null)).toEqual({ totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 });
  });

  it('counts per throttler and key, blocks past the limit, and starts clean after the block', async () => {
    const redis = new FakeRedis();
    const s = new RedisThrottlerStorage(redis);
    for (let i = 1; i <= 5; i++) expect((await s.increment('ip:1', 60_000, 5, 60_000, 'default')).isBlocked).toBe(false);
    const sixth = await s.increment('ip:1', 60_000, 5, 60_000, 'default');
    expect(sixth).toMatchObject({ totalHits: 6, isBlocked: true, timeToBlockExpire: 60 });
    // Another caller is unaffected.
    expect((await s.increment('ip:2', 60_000, 5, 60_000, 'default')).totalHits).toBe(1);
    redis.now += 30_000;
    expect((await s.increment('ip:1', 60_000, 5, 60_000, 'default')).isBlocked).toBe(true);
    redis.now += 30_001;
    expect(await s.increment('ip:1', 60_000, 5, 60_000, 'default')).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(redis.calls[0].slice(0, 2)).toEqual(['suave:throttle:default:ip:1:hits', 'suave:throttle:default:ip:1:block']);
  });

  it('uses the window as the block when no block duration is given', async () => {
    const redis = new FakeRedis();
    await new RedisThrottlerStorage(redis).increment('k', 60_000, 1, 0, 'default');
    expect(redis.calls[0][4]).toBe(60_000);
  });

  it('falls back to counting in memory when Redis is down, rather than failing the request', async () => {
    const redis = new FakeRedis();
    redis.fail = true;
    const s = new RedisThrottlerStorage(redis);
    const a = await s.increment('k', 60_000, 2, 60_000, 'default');
    const b = await s.increment('k', 60_000, 2, 60_000, 'default');
    const c = await s.increment('k', 60_000, 2, 60_000, 'default');
    expect([a.totalHits, b.totalHits, c.isBlocked]).toEqual([1, 2, true]);
  });

  it('stays in memory under test and without REDIS_URL', () => {
    expect(throttlerStorageFromEnv({ NODE_ENV: 'test', REDIS_URL: 'redis://localhost:6381' })).toBeUndefined();
    expect(throttlerStorageFromEnv({ NODE_ENV: 'production' })).toBeUndefined();
  });
});

describe('trust proxy', () => {
  it('trusts only private hops in production, none in development', () => {
    expect(trustProxySetting({ NODE_ENV: 'production' })).toBe('loopback, linklocal, uniquelocal');
    expect(trustProxySetting({ NODE_ENV: 'development' })).toBe(false);
  });
  it('never trusts every hop, even when told "true"', () => {
    expect(trustProxySetting({ TRUST_PROXY: 'true' })).toBe('loopback, linklocal, uniquelocal');
  });
  it('takes off, a hop count, or an explicit list', () => {
    expect(trustProxySetting({ NODE_ENV: 'production', TRUST_PROXY: 'false' })).toBe(false);
    expect(trustProxySetting({ TRUST_PROXY: '2' })).toBe(2);
    expect(trustProxySetting({ TRUST_PROXY: '10.0.0.0/8' })).toBe('10.0.0.0/8');
  });
});

import { publicApiUrl } from '../src/common/config/public-api';

describe('public API links', () => {
  it('always carry /api once, whichever way PUBLIC_API_BASE is written', () => {
    expect(publicApiUrl('media/a.png', { PUBLIC_API_BASE: 'https://api.suave.co.za' })).toBe('https://api.suave.co.za/api/media/a.png');
    expect(publicApiUrl('/media/a.png', { PUBLIC_API_BASE: 'https://api.suave.co.za/api/' })).toBe('https://api.suave.co.za/api/media/a.png');
    expect(publicApiUrl('public/ical/t/all.ics', {})).toBe('http://localhost:3100/api/public/ical/t/all.ics');
  });
});
