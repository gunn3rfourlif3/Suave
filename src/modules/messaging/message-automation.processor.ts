import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Job, Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { JOB_RUN_AUTOMATIONS, QUEUE_MESSAGING } from '@common/queue/queue.constants';
import { TenantRunner } from '@common/tenancy/tenant-runner.service';
import { MessagingService } from './messaging.service';

/**
 * Templates send at a whole hour of the property's day, so every ten minutes
 * is prompt enough; a confirmation arrives within minutes of the booking.
 */
export const AUTOMATIONS_EVERY_MS = 10 * 60_000;

/**
 * Sends the due confirmations, pre-arrival and post-stay messages. Each runs
 * in its own vendor's transaction, so one guest's failure is recorded and the
 * rest carry on; uq_messages_automation keeps a retry from sending twice.
 */
@Processor(QUEUE_MESSAGING)
export class MessageAutomationProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('MessageAutomations');

  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    @InjectQueue(QUEUE_MESSAGING) private readonly queue: Queue,
    private readonly runner: TenantRunner,
    private readonly messaging: MessagingService,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited, as with the other schedulers: Redis being down must not block boot.
    this.queue
      .upsertJobScheduler(JOB_RUN_AUTOMATIONS, { every: AUTOMATIONS_EVERY_MS }, { name: JOB_RUN_AUTOMATIONS })
      .catch((e) => this.log.warn(`Could not schedule message automations: ${e?.message ?? e}`));
  }

  async process(job: Job) {
    if (job.name !== JOB_RUN_AUTOMATIONS) return { sent: 0, failed: 0, skipped: 0 };
    return this.run();
  }

  async run(now = new Date()): Promise<{ sent: number; failed: number; skipped: number }> {
    const due: Array<{ vendorId: string; reservationId: string; templateId: string }> =
      await this.ds.query(`SELECT * FROM messaging_due(500)`);
    const tally = { sent: 0, failed: 0, skipped: 0 };
    for (const d of due) {
      try {
        const out = await this.runner.runInVendorContext(d.vendorId, () =>
          this.messaging.runAutomation(d.reservationId, d.templateId, now));
        tally[out]++;
      } catch (e: any) {
        tally.failed++;
        this.log.error(`Automation ${d.templateId} for booking ${d.reservationId} failed: ${e?.message ?? e}`);
      }
    }
    if (tally.sent || tally.failed) this.log.log(`Automations: ${tally.sent} sent, ${tally.failed} not delivered, ${tally.skipped} not due`);
    return tally;
  }
}
