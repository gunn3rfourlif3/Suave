import { Module } from '@nestjs/common';
import { LedgerModule } from '../ledger/ledger.module';
import { PaymentsModule } from '../payments/payments.module';
import { ReservationsModule } from '../reservations/reservations.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';

@Module({
  imports: [LedgerModule, PaymentsModule, ReservationsModule],
  controllers: [BillingController],
  providers: [BillingService],
})
export class BillingModule {}
