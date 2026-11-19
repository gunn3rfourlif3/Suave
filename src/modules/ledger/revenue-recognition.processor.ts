import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { JOB_RECOGNISE_REVENUE, QUEUE_LEDGER } from '@common/queue/queue.constants';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { FolioService } from './folio.service';

/**
 * Hourly rather than at midnight: "slept" is judged by each property's own
 * timezone, and an hourly pass catches every property's midnight without a
 * schedule per timezone. A night is charged once however often this runs.
 */
export const RECOGNITION_EVERY_MS = 60 * 60_000;
const BATCH = 500;

/**
 * The night audit: charges every slept night to its folio, which moves the
 * guest's prepayment from deferred revenue into accommodation income, VAT and
 * levy. Finds the stays through the SECURITY DEFINER revenue_recognition_due()
 * (a worker has no tenant context), then posts each inside its own vendor's
 * RLS transaction, so one stay that fails does not hold up the rest.
 */
@Processor(QUEUE_LEDGER)
export class RevenueRecognitionProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('RevenueRecognition');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectQueue(QUEUE_LEDGER) private readonly queue: Queue,
    private readonly runner: TenantRunner,
    private readonly folios: FolioService,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited, as with the hold sweep: Redis being down must not block boot.
    this.queue
      .upsertJobScheduler(JOB_RECOGNISE_REVENUE, { every: RECOGNITION_EVERY_MS }, { name: JOB_RECOGNISE_REVENUE })
      .catch((e) => this.log.warn(`Could not schedule revenue recognition: ${e?.message ?? e}`));
  }

  async process(job: Job) {
    if (job.name !== JOB_RECOGNISE_REVENUE) return { stays: 0, nights: 0, failed: 0 };
    return this.run();
  }

  async run(now = new Date()): Promise<{ stays: number; nights: number; failed: number }> {
    const due: Array<{ vendorId: string; reservationId: string }> = await this.ds.query(
      `SELECT * FROM revenue_recognition_due($1)`, [BATCH],
    );
    let nights = 0, failed = 0;
    for (const d of due) {
      try {
        const { posted } = await this.runner.runInVendorContext(d.vendorId, () => this.folios.postDueNights(d.reservationId, now));
        nights += posted;
      } catch (e: any) {
        failed++;
        this.log.error(`Could not charge nights for reservation ${d.reservationId}: ${e?.message ?? e}`);
      }
    }
    if (nights || failed) this.log.log(`Charged ${nights} night${nights === 1 ? '' : 's'} on ${due.length - failed} stay(s); ${failed} failed`);
    return { stays: due.length, nights, failed };
  }
}
