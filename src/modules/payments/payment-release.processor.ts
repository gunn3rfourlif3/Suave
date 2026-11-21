import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { JOB_RELEASE_PAYMENTS, QUEUE_PAYMENTS } from '@common/queue/queue.constants';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { PaymentsService } from './payments.service';

/** Links and lapsed holds are tidied every five minutes; nothing here is urgent to the minute. */
export const RELEASE_EVERY_MS = 5 * 60_000;

/**
 * Closes payment links nobody used (and links for stays that were cancelled),
 * then releases card holds on bookings that lapsed without the guest
 * confirming, each inside its own vendor's context. A release the gateway
 * refuses is recorded and tried again next time.
 */
@Processor(QUEUE_PAYMENTS)
export class PaymentReleaseProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('PaymentRelease');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectQueue(QUEUE_PAYMENTS) private readonly queue: Queue,
    private readonly runner: TenantRunner,
    private readonly payments: PaymentsService,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited, as with the other schedulers: Redis being down must not block boot.
    this.queue
      .upsertJobScheduler(JOB_RELEASE_PAYMENTS, { every: RELEASE_EVERY_MS }, { name: JOB_RELEASE_PAYMENTS })
      .catch((e) => this.log.warn(`Could not schedule payment release: ${e?.message ?? e}`));
  }

  async process(job: Job) {
    if (job.name !== JOB_RELEASE_PAYMENTS) return { links: 0, released: 0, failed: 0 };
    return this.run();
  }

  async run(): Promise<{ links: number; released: number; failed: number }> {
    const [{ n }] = await this.ds.query(`SELECT expire_payment_links() AS n`);
    const due: Array<{ vendorId: string; paymentId: string }> = await this.ds.query(`SELECT * FROM authorizations_to_release(200)`);
    let released = 0, failed = 0;
    for (const d of due) {
      try {
        if (await this.runner.runInVendorContext(d.vendorId, () => this.payments.releaseLapsed(d.paymentId))) released++;
        else failed++;
      } catch (e: any) {
        failed++;
        this.log.error(`Could not release payment ${d.paymentId}: ${e?.message ?? e}`);
      }
    }
    const links = Number(n);
    if (links || released || failed) this.log.log(`Closed ${links} link(s); released ${released} hold(s); ${failed} not released`);
    return { links, released, failed };
  }
}
