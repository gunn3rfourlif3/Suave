import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { QUEUE_ICAL } from '@common/queue/queue.constants';
import { ReservationsModule } from '../reservations/reservations.module';
import { IcalController, PublicIcalController } from './ical.controller';
import { IcalService } from './ical.service';
import { IcalFetcher } from './ical.fetcher';
import { IcalSyncProcessor } from './ical-sync.processor';

@Module({
  imports: [ReservationsModule, BullModule.registerQueue({ name: QUEUE_ICAL })],
  controllers: [PublicIcalController, IcalController],
  providers: [IcalService, IcalFetcher, IcalSyncProcessor],
})
export class IcalModule {}
