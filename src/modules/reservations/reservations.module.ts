import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_RESERVATIONS } from '@common/queue/queue.constants';
import { RatesModule } from '../rates/rates.module';
import { ReservationsController } from './reservations.controller';
import { ReservationsService } from './reservations.service';
import { HoldExpiryProcessor } from './hold-expiry.processor';

@Module({
  imports: [RatesModule, BullModule.registerQueue({ name: QUEUE_RESERVATIONS })],
  controllers: [ReservationsController],
  providers: [ReservationsService, HoldExpiryProcessor],
  exports: [ReservationsService],
})
export class ReservationsModule {}
