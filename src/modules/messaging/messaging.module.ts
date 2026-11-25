import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_MESSAGING } from '@common/queue/queue.constants';
import { MessagingController } from './messaging.controller';
import { MessageWebhookController } from './message-webhook.controller';
import { MessagingService } from './messaging.service';
import { MessageAutomationProcessor } from './message-automation.processor';

@Module({
  imports: [BullModule.registerQueue({ name: QUEUE_MESSAGING })],
  controllers: [MessagingController, MessageWebhookController],
  providers: [MessagingService, MessageAutomationProcessor],
  exports: [MessagingService],
})
export class MessagingModule {}
