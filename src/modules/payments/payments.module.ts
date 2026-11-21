import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_PAYMENTS } from '@common/queue/queue.constants';
import { PaymentModule } from '@providers/payment/payment.module';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsController } from './payments.controller';
import { PayController } from './pay.controller';
import { PaymentWebhookController } from './payment-webhook.controller';
import { PaymentsService } from './payments.service';
import { PaymentReleaseProcessor } from './payment-release.processor';

@Module({
  imports: [PaymentModule, LedgerModule, BullModule.registerQueue({ name: QUEUE_PAYMENTS })],
  controllers: [PaymentsController, PayController, PaymentWebhookController],
  providers: [PaymentsService, PaymentReleaseProcessor],
  exports: [PaymentsService],
})
export class PaymentsModule {}
