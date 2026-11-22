import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_RESERVATIONS } from '@common/queue/queue.constants';
import { RatesModule } from '../rates/rates.module';
import { GuestsModule } from '../guests/guests.module';
import { PaymentsModule } from '../payments/payments.module';
import { HousekeepingModule } from '../housekeeping/housekeeping.module';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';
import { HoldExpiryProcessor } from './hold-expiry.processor';

@Module({
  imports: [RatesModule, GuestsModule, PaymentsModule, HousekeepingModule, BullModule.registerQueue({ name: QUEUE_RESERVATIONS })],
  controllers: [ReservationsController],
  providers: [ReservationsService, HoldExpiryProcessor],
  exports: [ReservationsService],
})
export class ReservationsModule {}
