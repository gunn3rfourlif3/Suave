import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_RETENTION } from '@common/queue/queue.constants';
import { RetentionController } from './retention.controller';
import { RetentionService } from './retention.service';
import { RetentionProcessor } from './retention.processor';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_RETENTION })],
  controllers: [RetentionController],
  providers: [RetentionService, RetentionProcessor],
  exports: [RetentionService],
})
export class RetentionModule {}
