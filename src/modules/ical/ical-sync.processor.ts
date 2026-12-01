import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { JOB_SYNC_CALENDARS, QUEUE_ICAL } from '@common/queue/queue.constants';
import { IcalService } from './ical.service';

/**
 * Airbnb and Booking.com refresh their own exports every so often and read
 * ours on their own schedule, so a tighter loop here buys little: each feed
 * is read at most every half hour, and the pass runs every five minutes so
 * a new or failing feed is not left waiting for a full cycle.
 */
export const SYNC_EVERY_MINUTES = 30;
const PASS_EVERY_MS = 5 * 60_000;
const BATCH = 50;

/** Reads every due feed, one vendor transaction at a time; a failing feed does not stop the rest. */
@Processor(QUEUE_ICAL)
export class IcalSyncProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('CalendarSync');

  constructor(
    @InjectQueue(QUEUE_ICAL) private readonly queue: Queue,
    private readonly ical: IcalService,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited: Redis being down must not block boot.
    this.queue
      .upsertJobScheduler(JOB_SYNC_CALENDARS, { every: PASS_EVERY_MS }, { name: JOB_SYNC_CALENDARS })
      .catch((e) => this.log.warn(`Could not schedule calendar sync: ${e?.message ?? e}`));
  }

  async process(job: Job) {
    if (job.name !== JOB_SYNC_CALENDARS) return { feeds: 0, failed: 0 };
    return this.run();
  }

  async run(): Promise<{ feeds: number; failed: number; conflicts: number }> {
    const due = await this.ical.due(SYNC_EVERY_MINUTES, BATCH);
    let failed = 0, conflicts = 0;
    for (const d of due) {
      try {
        const r = await this.ical.syncFromWorker(d.vendorId, d.feedId);
        if (r && !r.ok) failed++;
        conflicts += r?.conflicts ?? 0;
      } catch (e: any) {
        failed++;
        this.log.error(`Could not sync calendar ${d.feedId}: ${e?.message ?? e}`);
      }
    }
    if (failed || conflicts) this.log.warn(`Synced ${due.length} calendar(s): ${failed} failed, ${conflicts} conflict(s)`);
    return { feeds: due.length, failed, conflicts };
  }
}
