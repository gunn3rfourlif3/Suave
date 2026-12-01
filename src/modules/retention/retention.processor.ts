import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { JOB_PURGE_EXPIRED_PII, QUEUE_RETENTION } from '@common/queue/queue.constants';
import { RetentionService } from './retention.service';

/**
 * Every six hours rather than nightly: retention is measured in days, so the
 * exact hour does not matter, and a missed run (deploy, Redis restart) is
 * made up within the same day.
 */
export const RETENTION_EVERY_MS = 6 * 60 * 60_000;

@Processor(QUEUE_RETENTION)
export class RetentionProcessor extends WorkerHost implements OnModuleInit {
  private readonly log = new Logger('RetentionJob');

  constructor(
    @InjectQueue(QUEUE_RETENTION) private readonly queue: Queue,
    private readonly retention: RetentionService,
  ) {
    super();
  }

  onModuleInit() {
    // Not awaited, as with every scheduler here: Redis being down must not block boot.
    this.queue
      .upsertJobScheduler(JOB_PURGE_EXPIRED_PII, { every: RETENTION_EVERY_MS }, { name: JOB_PURGE_EXPIRED_PII })
      .catch((e) => this.log.warn(`Could not schedule retention: ${e?.message ?? e}`));
  }

  async process(job: Job) {
    if (job.name !== JOB_PURGE_EXPIRED_PII) return null;
    return this.retention.runAll();
  }
}
