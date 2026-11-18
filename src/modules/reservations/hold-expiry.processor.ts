import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { JOB_EXPIRE_HOLDS, QUEUE_RESERVATIONS } from '@common/queue/queue.constants';

/** How often lapsed holds are released. A minute is the longest a dead hold can block a room. */
export const HOLD_SWEEP_MS = 60_000;

/**
 * Releases provisional bookings whose hold has run out, across every vendor,
 * through the SECURITY DEFINER expire_holds() (there is no tenant context in a
 * worker). Writes also call expire_holds() inline, so this sweep is what keeps
 * the calendar honest when nobody is booking.
 *
 * One job scheduler, upserted by every API instance: BullMQ keeps a single
 * schedule however many instances start.
 */
@Processor(QUEUE_RESERVATIONS)
export class HoldExpiryProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('HoldExpiry');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectQueue(QUEUE_RESERVATIONS) private readonly queue: Queue,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited: with Redis down, ioredis queues the command until it
    // connects, and an awaited upsert would hold the whole API's boot hostage.
    this.queue
      .upsertJobScheduler(JOB_EXPIRE_HOLDS, { every: HOLD_SWEEP_MS }, { name: JOB_EXPIRE_HOLDS })
      .catch((e) => this.log.warn(`Could not schedule the hold sweep: ${e?.message ?? e}`));
  }

  async process(job: Job): Promise<{ expired: number }> {
    if (job.name !== JOB_EXPIRE_HOLDS) return { expired: 0 };
    return this.sweep();
  }

  async sweep(): Promise<{ expired: number }> {
    const [{ n }] = await this.ds.query(`SELECT expire_holds() AS n`);
    if (n > 0) this.log.log(`Released ${n} lapsed hold${n === 1 ? '' : 's'}`);
    return { expired: Number(n) };
  }
}
