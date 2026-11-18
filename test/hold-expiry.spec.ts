import { HOLD_SWEEP_MS, HoldExpiryProcessor } from '../src/modules/reservations/hold-expiry.processor';
import { JOB_EXPIRE_HOLDS } from '../src/common/queue/queue.constants';

/** The worker's wiring; what expire_holds() does is proven in reservations-schema.spec.ts. */
describe('hold expiry worker', () => {
  const make = (n: number, upsert = jest.fn().mockResolvedValue(undefined)) => {
    const ds = { query: jest.fn().mockResolvedValue([{ n }]) };
    const queue = { upsertJobScheduler: upsert };
    return { p: new HoldExpiryProcessor(ds as any, queue as any), ds, queue };
  };

  it('schedules one sweep a minute under a fixed id, so many instances share one schedule', () => {
    const { p, queue } = make(0);
    p.onModuleInit();
    expect(queue.upsertJobScheduler).toHaveBeenCalledWith(JOB_EXPIRE_HOLDS, { every: HOLD_SWEEP_MS }, { name: JOB_EXPIRE_HOLDS });
    expect(HOLD_SWEEP_MS).toBe(60_000);
  });

  it('does not block boot or throw when Redis is unavailable', async () => {
    const { p } = make(0, jest.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    expect(() => p.onModuleInit()).not.toThrow();
    await new Promise((r) => setImmediate(r));
  });

  it('runs expire_holds() and reports how many lapsed', async () => {
    const { p, ds } = make(3);
    await expect(p.process({ name: JOB_EXPIRE_HOLDS } as any)).resolves.toEqual({ expired: 3 });
    expect(ds.query).toHaveBeenCalledWith('SELECT expire_holds() AS n');
  });

  it('ignores jobs it does not own', async () => {
    const { p, ds } = make(3);
    await expect(p.process({ name: 'something-else' } as any)).resolves.toEqual({ expired: 0 });
    expect(ds.query).not.toHaveBeenCalled();
  });
});
